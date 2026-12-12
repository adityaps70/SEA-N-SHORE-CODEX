#!/usr/bin/env python3
"""Classifies the targeted Terraform plan of the SEO Google secrets runner (infra/aws/app/seo-google-secrets.tf).

Accepts only:
  - creates of the four owner-set SSM SecureString parameters (standard tier, the AWS managed aws/ssm key, the stack's
    names, each starting as the placeholder);
  - a create or in-place update of the ECS execution role policy reading exactly those four and the token key
    (ssm:GetParameters), with no other statement key.
The token key is not a Terraform resource: the runner creates it inside AWS. No change at all prints
SEO_GOOGLE_PLAN=NO_CHANGES. Anything else (another resource, a delete, a replacement) exits non-zero with the reason.
Prints addresses, actions and attribute names only, never a value.

Usage: check-seo-google-secrets-plan.py PLAN_JSON
"""
import json
import sys

PREFIX = '/sea-n-shore/staging/seo-google'
ARN_PREFIX = 'arn:aws:ssm:ap-south-1:310356785722:parameter/sea-n-shore/staging/seo-google'
PLACEHOLDER = 'set-in-aws-console'

PARAMETERS = {
    'aws_ssm_parameter.seo_google_oauth_client_id': f'{PREFIX}/oauth-client-id',
    'aws_ssm_parameter.seo_google_oauth_client_secret': f'{PREFIX}/oauth-client-secret',
    'aws_ssm_parameter.seo_google_pagespeed_api_key': f'{PREFIX}/pagespeed-api-key',
    'aws_ssm_parameter.seo_google_service_account_json': f'{PREFIX}/service-account-json',
}
POLICY = 'aws_iam_role_policy.ecs_execution_seo_google_parameters'
POLICY_NAME = 'sea-n-shore-staging-seo-google-parameters'
POLICY_ROLE = 'sea-n-shore-staging-ecs-execution'
POLICY_ACTIONS = ['ssm:GetParameters']
POLICY_RESOURCES = sorted(f'{ARN_PREFIX}/{n}' for n in (
    'oauth-client-id', 'oauth-client-secret', 'token-key', 'pagespeed-api-key', 'service-account-json'))


def refuse(message):
    raise SystemExit(f'Refusing: {message}')


def has_unknown(value):
    """True only when a leaf is true: Terraform writes [{}] or [false] for nested blocks with nothing unknown."""
    if value is True:
        return True
    if isinstance(value, dict):
        return any(has_unknown(v) for v in value.values())
    if isinstance(value, list):
        return any(has_unknown(v) for v in value)
    return False


def as_list(value):
    return value if isinstance(value, list) else [value]


def check_parameter(address, change):
    after = change.get('after') or {}
    unknown = change.get('after_unknown') or {}
    if after.get('name') != PARAMETERS[address]:
        refuse(f'{address} must be named {PARAMETERS[address]}')
    if after.get('type') != 'SecureString' or after.get('tier') != 'Standard':
        refuse(f'{address} must be a standard-tier SecureString')
    if not unknown.get('key_id') and after.get('key_id') not in (None, '', 'alias/aws/ssm'):
        refuse(f'{address} must use the AWS managed aws/ssm key')
    # Compared, never printed: the owner sets the real value in the console later.
    if unknown.get('value') or after.get('value') != PLACEHOLDER:
        refuse(f'{address} must be created with the placeholder value')


def check_policy(change):
    actions = change['actions']
    before, after = change.get('before') or {}, change.get('after') or {}
    unknown = change.get('after_unknown') or {}
    if after.get('name') != POLICY_NAME or after.get('role') != POLICY_ROLE:
        refuse(f'{POLICY} must be {POLICY_NAME} on {POLICY_ROLE}')
    if actions == ['update']:
        changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k))
        if any(has_unknown(v) for v in unknown.values()):
            refuse(f'the {POLICY} update has unknown values')
        if changed != ['policy']:
            refuse(f'attributes other than the policy document change on {POLICY}: {changed}')
    if unknown.get('policy'):
        # A create before the parameters exist: their ARNs (in the document) are only known at apply. The document
        # is pinned by scripts/aws/seo-google-secrets-infra.test.mjs and checked live after the apply.
        if actions != ['create']:
            refuse(f'the {POLICY} update has unknown values')
        return
    statements = json.loads(after.get('policy') or '{}').get('Statement', [])
    statements = [statements] if isinstance(statements, dict) else statements
    if len(statements) != 1 or statements[0].get('Effect') != 'Allow':
        refuse(f'{POLICY} must hold exactly one Allow statement')
    if sorted(as_list(statements[0].get('Action'))) != POLICY_ACTIONS:
        refuse(f'{POLICY} must allow exactly {POLICY_ACTIONS}')
    if sorted(as_list(statements[0].get('Resource'))) != POLICY_RESOURCES:
        refuse(f'{POLICY} must be scoped to exactly {POLICY_RESOURCES}')
    if set(statements[0]) - {'Sid', 'Effect', 'Action', 'Resource'}:
        refuse(f'{POLICY} must not carry conditions or other statement keys')


def main(argv):
    plan_path = argv[1]
    with open(plan_path) as f:
        plan = json.load(f)
    changes = [r for r in plan.get('resource_changes', []) if r.get('change', {}).get('actions') != ['no-op']]
    if not changes:
        print('SEO_GOOGLE_PLAN=NO_CHANGES')
        return 0
    seen = set()
    for resource in changes:
        address, change = resource['address'], resource['change']
        actions = change['actions']
        if address in seen:
            refuse(f'{address} appears twice in the plan')
        seen.add(address)
        if address in PARAMETERS and actions == ['create']:
            check_parameter(address, change)
        elif address == POLICY and actions in (['create'], ['update']):
            check_policy(change)
        else:
            refuse('the plan changes ' + ', '.join(f"{c['address']} {c['change']['actions']}" for c in changes))
    print('SEO_GOOGLE_PLAN=CHANGES')
    print(f'SEO_GOOGLE_PLAN_CHANGES={len(changes)}')
    for resource in changes:
        print(f"SEO_GOOGLE_CHANGE={resource['address']}|{'+'.join(resource['change']['actions'])}")
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
