#!/usr/bin/env python3
"""Classifies the targeted Terraform plan of the Sign in with Apple runner (infra/aws/app/apple-sign-in.tf and the two
auth.tf lines it needs; scripts/aws/apple-sign-in-infra.sh).

Accepts only:
  - creates of the proof key random_password and the four SSM SecureString parameters (standard tier, the stack's
    names, the three owner-set ones starting as the placeholder);
  - a create or in-place update of the ECS execution role policy reading exactly the four parameters
    (ssm:GetParameters);
  - creates of the CUSTOM_AUTH Lambda's role (assumed by Lambda only), its AWSLambdaBasicExecutionRole attachment, its
    policy reading exactly the proof key (ssm:GetParameter), its 14-day log group, the Lambda itself (nodejs22.x, the
    reviewed handler, timeout and memory, environment exactly APPLE_PROOF_PARAMETER = the proof key's name) and
    Cognito's permission to invoke it; later, an in-place update of that Lambda's code only;
  - an in-place update of the user pool whose lambda_config gains exactly define/create/verify auth challenge = the
    Apple Lambda (unknown only while the Lambda is created in the same plan); every other pool setting stays;
  - an in-place update of the mobile client whose explicit_auth_flows go from exactly password + SRP to exactly
    custom auth + password + SRP, and nothing else;
  - reads of the Lambda archives (data.archive_file.*), which compute code hashes and change nothing.
No change at all prints APPLE_SIGN_IN_PLAN=NO_CHANGES. Anything else (another resource, the web client, a delete, a
replacement) exits non-zero with the reason. Prints addresses, actions and attribute names only, never a value.

Usage: check-apple-sign-in-plan.py PLAN_JSON
"""
import json
import sys

PREFIX = '/sea-n-shore/staging/apple-sign-in'
ARN_PREFIX = 'arn:aws:ssm:ap-south-1:310356785722:parameter/sea-n-shore/staging/apple-sign-in'
PLACEHOLDER = 'set-in-aws-console'
FUNCTION_NAME = 'sea-n-shore-staging-cognito-apple-custom-auth'
FUNCTION_ARN = 'arn:aws:lambda:ap-south-1:310356785722:function:sea-n-shore-staging-cognito-apple-custom-auth'

RANDOM = 'random_password.apple_sign_in_proof_key'
PARAMETERS = {
    'aws_ssm_parameter.apple_sign_in_proof_key': {'name': f'{PREFIX}/proof-key', 'placeholder': False},
    'aws_ssm_parameter.apple_sign_in_private_key': {'name': f'{PREFIX}/private-key', 'placeholder': True},
    'aws_ssm_parameter.apple_sign_in_team_id': {'name': f'{PREFIX}/team-id', 'placeholder': True},
    'aws_ssm_parameter.apple_sign_in_key_id': {'name': f'{PREFIX}/key-id', 'placeholder': True},
}
EXECUTION_POLICY = 'aws_iam_role_policy.ecs_execution_apple_sign_in_parameters'
LAMBDA_ROLE = 'aws_iam_role.cognito_apple_custom_auth'
LOGS_ATTACHMENT = 'aws_iam_role_policy_attachment.cognito_apple_custom_auth_logs'
LAMBDA_POLICY = 'aws_iam_role_policy.cognito_apple_custom_auth_proof_key'
POLICIES = {
    EXECUTION_POLICY: {
        'name': 'sea-n-shore-staging-apple-sign-in-parameters',
        'role': 'sea-n-shore-staging-ecs-execution',
        'actions': ['ssm:GetParameters'],
        'resources': sorted(f'{ARN_PREFIX}/{n}' for n in ('proof-key', 'private-key', 'team-id', 'key-id')),
    },
    LAMBDA_POLICY: {
        'name': 'sea-n-shore-staging-cognito-apple-custom-auth-proof-key',
        'role': FUNCTION_NAME,
        'actions': ['ssm:GetParameter'],
        'resources': [f'{ARN_PREFIX}/proof-key'],
    },
}
LOG_GROUP = 'aws_cloudwatch_log_group.cognito_apple_custom_auth'
LAMBDA = 'aws_lambda_function.cognito_apple_custom_auth'
PERMISSION = 'aws_lambda_permission.cognito_apple_custom_auth'
POOL = 'aws_cognito_user_pool.app'
MOBILE_CLIENT = 'aws_cognito_user_pool_client.mobile'

BASIC_EXECUTION = 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole'
TRIGGERS = ('define_auth_challenge', 'create_auth_challenge', 'verify_auth_challenge_response')
# What Cognito updates by itself on any pool change (as in scripts/aws/sms-retirement-infra.sh).
POOL_DERIVED = {'last_modified_date', 'estimated_number_of_users'}
FLOWS_BEFORE = ['ALLOW_USER_PASSWORD_AUTH', 'ALLOW_USER_SRP_AUTH']
FLOWS_AFTER = ['ALLOW_CUSTOM_AUTH', 'ALLOW_USER_PASSWORD_AUTH', 'ALLOW_USER_SRP_AUTH']
# What AWS derives from new code (as in check-signup-protection-plan.py).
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


def first(value):
    return (value or [{}])[0] if isinstance(value, list) else (value or {})


def changed_attributes(change):
    before, after = change.get('before') or {}, change.get('after') or {}
    unknown = change.get('after_unknown') or {}
    return {k for k in set(before) | set(after) if before.get(k) != after.get(k)} | {k for k, v in unknown.items() if has_unknown(v)}


def check_random(change):
    after = change.get('after') or {}
    if after.get('length') != 64 or after.get('special') is not False:
        refuse('the proof key must be a 64-character random_password without special characters')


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


def check_policy(address, change, creating):
    expected = POLICIES[address]
    actions = change['actions']
    after = change.get('after') or {}
    unknown = change.get('after_unknown') or {}
    if after.get('name') != expected['name']:
        refuse(f'{address} must be named {expected["name"]}')
    # The Lambda role's id is only known once it exists (it is created in the same plan).
    if not (unknown.get('role') is True and address == LAMBDA_POLICY and LAMBDA_ROLE in creating) and after.get('role') != expected['role']:
        refuse(f'{address} must be on {expected["role"]}')
    if actions == ['update']:
        if changed_attributes(change) != {'policy'}:
            refuse(f'attributes other than the policy document change on {address}: {sorted(changed_attributes(change))}')
    if unknown.get('policy'):
        # A create before the parameters exist: their ARNs (in the document) are only known at apply. The document
        # is pinned by scripts/aws/apple-sign-in-infra.test.mjs and checked live after the apply.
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


def check_role(change):
    after = change.get('after') or {}
    if after.get('name') != FUNCTION_NAME:
        refuse(f'{LAMBDA_ROLE} must be named {FUNCTION_NAME}')
    statements = json.loads(after.get('assume_role_policy') or '{}').get('Statement', [])
    statements = [statements] if isinstance(statements, dict) else statements
    if len(statements) != 1 or statements[0].get('Effect') != 'Allow' or statements[0].get('Action') != 'sts:AssumeRole':
        refuse(f'{LAMBDA_ROLE} must have exactly one sts:AssumeRole statement')
    if statements[0].get('Principal') != {'Service': 'lambda.amazonaws.com'} or set(statements[0]) - {'Effect', 'Principal', 'Action'}:
        refuse(f'{LAMBDA_ROLE} may be assumed by Lambda only')
    if after.get('managed_policy_arns') or after.get('inline_policy') not in (None, []):
        refuse(f'{LAMBDA_ROLE} must not carry managed or inline policies of its own')


def check_attachment(change, creating):
    after = change.get('after') or {}
    unknown = change.get('after_unknown') or {}
    if after.get('policy_arn') != BASIC_EXECUTION:
        refuse(f'{LOGS_ATTACHMENT} must attach exactly AWSLambdaBasicExecutionRole')
    if not (unknown.get('role') is True and LAMBDA_ROLE in creating) and after.get('role') != FUNCTION_NAME:
        refuse(f'{LOGS_ATTACHMENT} must be on {FUNCTION_NAME}')


def check_log_group(change):
    after = change.get('after') or {}
    if after.get('name') != f'/aws/lambda/{FUNCTION_NAME}' or after.get('retention_in_days') != 14:
        refuse(f'{LOG_GROUP} must be /aws/lambda/{FUNCTION_NAME} with 14-day retention')


def environment_variables(side):
    blocks = side.get('environment') or []
    return (blocks[0] or {}).get('variables') or {} if isinstance(blocks, list) and blocks else {}


def check_lambda(change):
    after = change.get('after') or {}
    unknown = change.get('after_unknown') or {}
    if change['actions'] == ['update']:
        extra = sorted(changed_attributes(change) - LAMBDA_CODE_ATTRIBUTES)
        if extra:
            refuse(f'the Apple custom auth Lambda update changes more than its code: {extra}')
        return
    if after.get('function_name') != FUNCTION_NAME:
        refuse(f'the Lambda must be named {FUNCTION_NAME}')
    if (after.get('runtime'), after.get('handler'), after.get('timeout'), after.get('memory_size')) != ('nodejs22.x', 'cognito-apple-custom-auth.handler', 5, 128):
        refuse('the Lambda must be nodejs22.x, handler cognito-apple-custom-auth.handler, timeout 5, memory 128')
    if after.get('vpc_config') or after.get('layers') or after.get('file_system_config'):
        refuse('the Lambda must have no VPC, layers or file system')
    if has_unknown(unknown.get('environment')):
        refuse('the Lambda environment has unknown values')
    variables = environment_variables(after)
    if variables != {'APPLE_PROOF_PARAMETER': PARAMETERS['aws_ssm_parameter.apple_sign_in_proof_key']['name']}:
        # Names only, never values.
        refuse(f'the Lambda environment must be exactly APPLE_PROOF_PARAMETER = the proof key name (plan has {sorted(variables)})')


def check_permission(change):
    after = change.get('after') or {}
    expected = {
        'action': 'lambda:InvokeFunction',
        'function_name': FUNCTION_NAME,
        'principal': 'cognito-idp.amazonaws.com',
        'source_account': '310356785722',
        'source_arn': 'arn:aws:cognito-idp:ap-south-1:310356785722:userpool/*',
        'statement_id': 'AllowCognitoAppleCustomAuth',
    }
    for key, value in expected.items():
        if after.get(key) != value:
            refuse(f'{PERMISSION} {key} must be the reviewed value')


def check_pool(change, creating):
    if change['actions'] != ['update']:
        refuse(f"the user pool {change['actions']} is not an in-place update")
    extra = sorted(changed_attributes(change) - POOL_DERIVED - {'lambda_config'})
    if extra:
        refuse(f'the user pool update changes more than its lambda_config: {extra}')
    before = first((change.get('before') or {}).get('lambda_config'))
    after = first((change.get('after') or {}).get('lambda_config'))
    unknown = first((change.get('after_unknown') or {}).get('lambda_config'))
    unknown = unknown if isinstance(unknown, dict) else {}
    other = sorted(k for k in set(before) | set(after) | {k for k, v in unknown.items() if has_unknown(v)}
                   if k not in TRIGGERS and (before.get(k) != after.get(k) or has_unknown(unknown.get(k))))
    if other:
        refuse(f'the user pool lambda_config change reaches beyond the custom auth triggers: {other}')
    for trigger in TRIGGERS:
        if before.get(trigger) not in (None, '', FUNCTION_ARN):
            refuse(f'the user pool {trigger} trigger is already set to another function')
        if unknown.get(trigger) is True:
            if LAMBDA not in creating:
                refuse(f'the user pool {trigger} trigger is unknown although the Apple Lambda already exists')
        elif after.get(trigger) != FUNCTION_ARN:
            refuse(f'the user pool {trigger} trigger must be the Apple custom auth Lambda')
    return [t for t in TRIGGERS if before.get(t) != FUNCTION_ARN]


def check_mobile_client(change):
    if change['actions'] != ['update']:
        refuse(f"the mobile client {change['actions']} is not an in-place update")
    changed = changed_attributes(change)
    if changed != {'explicit_auth_flows'}:
        refuse(f'the mobile client update changes more than its sign-in flows: {sorted(changed)}')
    before, after = change.get('before') or {}, change.get('after') or {}
    if sorted(before.get('explicit_auth_flows') or []) != FLOWS_BEFORE or sorted(after.get('explicit_auth_flows') or []) != FLOWS_AFTER:
        refuse('the mobile client flows must go from exactly password + SRP to exactly custom auth + password + SRP')
    if after.get('name') != 'sea-n-shore-staging-mobile':
        refuse('only the mobile client may gain custom auth')


def main(argv):
    with open(argv[1]) as f:
        plan = json.load(f)
    changes = []
    for resource in plan.get('resource_changes', []):
        actions = resource.get('change', {}).get('actions')
        if actions == ['no-op']:
            continue
        if resource['address'].startswith('data.archive_file.') and actions == ['read']:
            continue
        changes.append(resource)
    if not changes:
        print('APPLE_SIGN_IN_PLAN=NO_CHANGES')
        return 0
    creating = {r['address'] for r in changes if r['change']['actions'] == ['create']}
    seen = set()
    triggers_added = []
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
        elif address == EXECUTION_POLICY and actions in (['create'], ['update']):
            check_policy(address, change, creating)
        elif address == LAMBDA_POLICY and actions == ['create']:
            check_policy(address, change, creating)
        elif address == LAMBDA_ROLE and actions == ['create']:
            check_role(change)
        elif address == LOGS_ATTACHMENT and actions == ['create']:
            check_attachment(change, creating)
        elif address == LOG_GROUP and actions == ['create']:
            check_log_group(change)
        elif address == LAMBDA and actions in (['create'], ['update']):
            check_lambda(change)
        elif address == PERMISSION and actions == ['create']:
            check_permission(change)
        elif address == POOL:
            triggers_added = check_pool(change, creating)
        elif address == MOBILE_CLIENT:
            check_mobile_client(change)
        else:
            refuse('the plan changes ' + ', '.join(f"{c['address']} {c['change']['actions']}" for c in changes))
    print('APPLE_SIGN_IN_PLAN=CHANGES')
    print(f'APPLE_SIGN_IN_PLAN_CHANGES={len(changes)}')
    for resource in changes:
        print(f"APPLE_SIGN_IN_CHANGE={resource['address']}|{'+'.join(resource['change']['actions'])}")
    print('APPLE_SIGN_IN_POOL_TRIGGERS_ADDED=' + (','.join(triggers_added) or 'none'))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
