#!/usr/bin/env python3
"""Classifies the targeted Terraform plan of the sign-up protection runner (infra/aws/app/signup-protection.tf).

Accepts only:
  - creates of the ticket key random_password and the three SSM SecureString parameters (standard tier, the stack's
    names, the two owner-set ones starting as the placeholder);
  - creates or in-place updates of the two role policies: the ECS execution role reading exactly the three parameters
    (ssm:GetParameters) and the PreSignUp Lambda role reading exactly the ticket key (ssm:GetParameter);
  - an in-place update of the PreSignUp Lambda whose only changes are its code (source_code_hash and what AWS derives
    from it) and its environment, which must become exactly SIGNUP_TICKET_PARAMETER (the ticket key's name) and
    SIGNUP_TICKET_MODE (the mode the runner passes);
  - the read of the Lambda's archive data source.
No change at all prints SIGNUP_PROTECTION_PLAN=NO_CHANGES. Anything else (another resource, a delete, a replacement)
exits non-zero with the reason. Prints addresses, actions and attribute names only, never a value.

Usage: check-signup-protection-plan.py PLAN_JSON TICKET_MODE
"""
import json
import sys

PREFIX = '/sea-n-shore/staging/signup'
ARN_PREFIX = 'arn:aws:ssm:ap-south-1:310356785722:parameter/sea-n-shore/staging/signup'
PLACEHOLDER = 'set-in-aws-console'

RANDOM = 'random_password.signup_ticket_key'
PARAMETERS = {
    'aws_ssm_parameter.signup_turnstile_secret': {'name': f'{PREFIX}/turnstile-secret', 'placeholder': True},
    'aws_ssm_parameter.signup_test_run_key': {'name': f'{PREFIX}/test-run-key', 'placeholder': True},
    'aws_ssm_parameter.signup_ticket_key': {'name': f'{PREFIX}/ticket-key', 'placeholder': False},
}
POLICIES = {
    'aws_iam_role_policy.ecs_execution_signup_parameters': {
        'name': 'sea-n-shore-staging-signup-parameters',
        'role': 'sea-n-shore-staging-ecs-execution',
        'actions': ['ssm:GetParameters'],
        'resources': sorted(f'{ARN_PREFIX}/{n}' for n in ('turnstile-secret', 'ticket-key', 'test-run-key')),
    },
    'aws_iam_role_policy.cognito_pre_sign_up_ticket_key': {
        'name': 'sea-n-shore-staging-cognito-pre-sign-up-ticket-key',
        'role': 'sea-n-shore-staging-cognito-pre-sign-up-link',
        'actions': ['ssm:GetParameter'],
        'resources': [f'{ARN_PREFIX}/ticket-key'],
    },
}
LAMBDA = 'aws_lambda_function.cognito_pre_sign_up_link'
ARCHIVE = 'data.archive_file.cognito_pre_sign_up_link'

# What AWS derives from new code (as in check-realtime-fanout-plan.py), plus the environment checked below.
LAMBDA_CODE_ATTRIBUTES = {'source_code_hash', 'code_sha256', 'last_modified', 'qualified_arn', 'qualified_invoke_arn', 'version'}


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


def check_random(change):
    after = change.get('after') or {}
    if after.get('length') != 64 or after.get('special') is not False:
        refuse('the ticket key must be a 64-character random_password without special characters')


def check_parameter(address, change):
    expected = PARAMETERS[address]
    after = change.get('after') or {}
    unknown = change.get('after_unknown') or {}
    if after.get('name') != expected['name']:
        refuse(f'{address} must be named {expected["name"]}')
    if after.get('type') != 'SecureString' or after.get('tier') != 'Standard':
        refuse(f'{address} must be a standard-tier SecureString')
    if not unknown.get('key_id') and after.get('key_id') not in (None, '', 'alias/aws/ssm'):
        refuse(f'{address} must use the AWS managed aws/ssm key')
    if expected['placeholder']:
        # Compared, never printed: the owner sets the real value in the console later.
        if unknown.get('value') or after.get('value') != PLACEHOLDER:
            refuse(f'{address} must be created with the placeholder value')


def check_policy(address, change):
    expected = POLICIES[address]
    actions = change['actions']
    before, after = change.get('before') or {}, change.get('after') or {}
    unknown = change.get('after_unknown') or {}
    if after.get('name') != expected['name'] or after.get('role') != expected['role']:
        refuse(f'{address} must be {expected["name"]} on {expected["role"]}')
    if actions == ['update']:
        changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k))
        if any(has_unknown(v) for v in unknown.values()):
            refuse(f'the {address} update has unknown values')
        if changed != ['policy']:
            refuse(f'attributes other than the policy document change on {address}: {changed}')
    if unknown.get('policy'):
        # A create before the parameters exist: their ARNs (in the document) are only known at apply. The document
        # is pinned by scripts/aws/signup-protection-infra.test.mjs and checked live after the apply.
        if actions != ['create']:
            refuse(f'the {address} update has unknown values')
        return
    statements = json.loads(after.get('policy') or '{}').get('Statement', [])
    statements = [statements] if isinstance(statements, dict) else statements
    if len(statements) != 1 or statements[0].get('Effect') != 'Allow':
        refuse(f'{address} must hold exactly one Allow statement')
    if sorted(as_list(statements[0].get('Action'))) != expected['actions']:
        refuse(f'{address} must allow exactly {expected["actions"]}')
    if sorted(as_list(statements[0].get('Resource'))) != expected['resources']:
        refuse(f'{address} must be scoped to exactly {expected["resources"]}')
    if set(statements[0]) - {'Sid', 'Effect', 'Action', 'Resource'}:
        refuse(f'{address} must not carry conditions or other statement keys')


def environment_variables(side):
    blocks = side.get('environment') or []
    return (blocks[0] or {}).get('variables') or {} if isinstance(blocks, list) and blocks else {}


def check_lambda(change, ticket_mode):
    if change['actions'] != ['update']:
        refuse(f"the PreSignUp Lambda {change['actions']} is not an in-place update")
    before, after = change.get('before') or {}, change.get('after') or {}
    unknown = change.get('after_unknown') or {}
    unknown_names = {k for k, v in unknown.items() if has_unknown(v)}
    changed = {k for k in set(before) | set(after) if before.get(k) != after.get(k)} | unknown_names
    extra = sorted(changed - LAMBDA_CODE_ATTRIBUTES - {'environment'})
    if extra:
        refuse(f'the PreSignUp Lambda update changes more than its code and environment: {extra}')
    if not changed & {'source_code_hash', 'environment'}:
        refuse('the PreSignUp Lambda update changes neither its code nor its environment')
    if 'environment' in unknown_names:
        refuse('the PreSignUp Lambda environment has unknown values')
    expected = {'SIGNUP_TICKET_PARAMETER': PARAMETERS['aws_ssm_parameter.signup_ticket_key']['name'], 'SIGNUP_TICKET_MODE': ticket_mode}
    variables = environment_variables(after)
    if variables != expected:
        # Names only, never values.
        refuse(f'the PreSignUp Lambda environment must be exactly {sorted(expected)} (plan has {sorted(variables)}) with the ticket key name and mode {ticket_mode}')
    return sorted(changed & ({'source_code_hash', 'environment'}))


def main(argv):
    plan_path, ticket_mode = argv[1:3]
    if ticket_mode not in ('report', 'enforce'):
        refuse(f'unsupported ticket mode {ticket_mode}')
    with open(plan_path) as f:
        plan = json.load(f)
    changes = []
    for resource in plan.get('resource_changes', []):
        actions = resource.get('change', {}).get('actions')
        if actions == ['no-op']:
            continue
        if resource['address'] == ARCHIVE and actions == ['read']:
            continue
        changes.append(resource)
    if not changes:
        print('SIGNUP_PROTECTION_PLAN=NO_CHANGES')
        return 0
    seen = set()
    lambda_changes = []
    for resource in changes:
        address, change = resource['address'], resource['change']
        actions = change['actions']
        if address in seen:
            refuse(f'{address} appears twice in the plan')
        seen.add(address)
        if address == RANDOM and actions == ['create']:
            check_random(change)
        elif address in PARAMETERS and actions == ['create']:
            check_parameter(address, change)
        elif address in POLICIES and actions in (['create'], ['update']):
            check_policy(address, change)
        elif address == LAMBDA:
            lambda_changes = check_lambda(change, ticket_mode)
        else:
            refuse('the plan changes ' + ', '.join(f"{c['address']} {c['change']['actions']}" for c in changes))
    print('SIGNUP_PROTECTION_PLAN=CHANGES')
    print(f'SIGNUP_PROTECTION_PLAN_CHANGES={len(changes)}')
    for resource in changes:
        print(f"SIGNUP_PROTECTION_CHANGE={resource['address']}|{'+'.join(resource['change']['actions'])}")
    print('SIGNUP_PROTECTION_LAMBDA_CHANGES=' + (','.join(lambda_changes) or 'none'))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
