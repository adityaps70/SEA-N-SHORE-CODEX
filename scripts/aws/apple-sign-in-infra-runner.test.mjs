// Sign in with Apple (first January 2027 deploy): the guarded runner for infra/aws/app/apple-sign-in.tf and the two
// auth.tf lines it needs. A targeted plan; the classifier accepts only the new parameters, policies, Lambda and its
// permission, the pool gaining exactly the three custom auth triggers and the mobile client gaining exactly
// ALLOW_CUSTOM_AUTH (deletes, replacements and the web client are refused); a plan never changes AWS; apply-once
// applies only the classified plan after the exact-head, account and branch checks, then checks the live result.
// No parameter value is ever read or printed, and neither are the pool or client ids.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { guardAction } from './guard-value.mjs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const script = read('./apple-sign-in-infra.sh')
const workflow = read('../../.github/workflows/aws-apple-sign-in-infra.yml')
const ci = read('../../.github/workflows/aws-infra-ci.yml')
const terraform = read('../../infra/aws/app/apple-sign-in.tf')
const auth = read('../../infra/aws/app/auth.tf')
const classifier = new URL('./check-apple-sign-in-plan.py', import.meta.url).pathname

const SHA = 'a'.repeat(40)
const PREFIX = '/sea-n-shore/staging/apple-sign-in'
const ARN = 'arn:aws:ssm:ap-south-1:310356785722:parameter/sea-n-shore/staging/apple-sign-in'
const FUNCTION = 'sea-n-shore-staging-cognito-apple-custom-auth'
const FUNCTION_ARN = `arn:aws:lambda:ap-south-1:310356785722:function:${FUNCTION}`
const RANDOM = 'random_password.apple_sign_in_proof_key'
const PROOF = 'aws_ssm_parameter.apple_sign_in_proof_key'
const PRIVATE = 'aws_ssm_parameter.apple_sign_in_private_key'
const TEAM = 'aws_ssm_parameter.apple_sign_in_team_id'
const KEY_ID = 'aws_ssm_parameter.apple_sign_in_key_id'
const EXECUTION = 'aws_iam_role_policy.ecs_execution_apple_sign_in_parameters'
const ROLE = 'aws_iam_role.cognito_apple_custom_auth'
const LOGS = 'aws_iam_role_policy_attachment.cognito_apple_custom_auth_logs'
const LAMBDA_POLICY = 'aws_iam_role_policy.cognito_apple_custom_auth_proof_key'
const LOG_GROUP = 'aws_cloudwatch_log_group.cognito_apple_custom_auth'
const LAMBDA = 'aws_lambda_function.cognito_apple_custom_auth'
const PERMISSION = 'aws_lambda_permission.cognito_apple_custom_auth'
const POOL = 'aws_cognito_user_pool.app'
const MOBILE = 'aws_cognito_user_pool_client.mobile'
const TARGETS = [RANDOM, PROOF, PRIVATE, TEAM, KEY_ID, EXECUTION, ROLE, LOGS, LAMBDA_POLICY, LOG_GROUP, LAMBDA, PERMISSION, POOL, MOBILE]
const NAMES = { [PROOF]: 'proof-key', [PRIVATE]: 'private-key', [TEAM]: 'team-id', [KEY_ID]: 'key-id' }
const TRIGGERS = ['define_auth_challenge', 'create_auth_challenge', 'verify_auth_challenge_response']

test('guard reads plan or apply-once, exact-head SHA, staging account, host lock, and the exact targets', () => {
  assert.ok(['plan', 'apply-once'].includes(guardAction(read('./apple-sign-in-infra-action.txt'))))
  assert.match(script, /^EXPECTED_ACCOUNT="310356785722"$/m)
  assert.match(script, /\[\[ "\$\{APPLE_SIGN_IN_INFRA_EXPECTED_SHA:-\}" =~ \^\[0-9a-f\]\{40\}\$ \]\]/)
  assert.match(script, /\[\[ "\$\(git rev-parse HEAD\)" == "\$APPLE_SIGN_IN_INFRA_EXPECTED_SHA" \]\]/)
  assert.match(script, /\[\[ "\$\(git remote get-url origin\)" == "https:\/\/github\.com\/adityaps70\/SEA-N-SHORE-CODEX\.git" \]\]/)
  assert.match(script, /git diff --quiet HEAD -- infra\/aws\/app scripts\/aws\/apple-sign-in-infra\.sh scripts\/aws\/check-apple-sign-in-plan\.py "\$ACTION_FILE" "\$SITE_URL_FILE"/)
  assert.match(script, /\[\[ "\$\(aws sts get-caller-identity --query Account --output text\)" == "\$EXPECTED_ACCOUNT" \]\]/)
  const account = script.search(/get-caller-identity/)
  const lock = script.indexOf('source scripts/aws/bootstrap-terraform-lock.sh')
  assert.ok(account > 0 && lock > account && lock < script.indexOf('terraform '), 'host lock right after the account check, before Terraform')
  assert.match(script, /jq -e '\.lineage == "197a6fae-9997-636e-e52b-c3ac6da85d90"'/)
  assert.match(script, /case "\$ACTION" in plan\|apply-once\) ;;/)
  assert.deepEqual(/TARGETS=\(\n((?:  .+\n)+)\)/.exec(script)[1].trim().split(/\n\s*/), TARGETS)
  assert.match(script, /terraform_plan_bounded "\$WORK_DIR\/\$1\.log" -chdir="\$APP_DIR" plan /)
  // The PreSignUp ticket mode is kept as applied, never changed by this runner.
  assert.match(script, /assert ticket_mode in \('report', 'enforce'\)/)
  assert.match(script, /'signup_ticket_mode': ticket_mode,/)
})

test('the targets and the allow-list name the resources the Terraform really declares', () => {
  for (const address of TARGETS) {
    const [type, name] = address.split('.')
    assert.match(type === 'aws_cognito_user_pool' || type === 'aws_cognito_user_pool_client' ? auth : terraform, new RegExp(`resource "${type}" "${name}" \\{`), address)
  }
  const checker = readFileSync(classifier, 'utf8')
  for (const address of TARGETS) assert.ok(checker.includes(`'${address}'`), address)
  assert.match(checker, /PLACEHOLDER = 'set-in-aws-console'/)
  assert.match(checker, new RegExp(`FUNCTION_NAME = '${FUNCTION}'`))
  // auth.tf: the three triggers are the Apple Lambda, and only the mobile client allows custom auth.
  for (const trigger of TRIGGERS) assert.match(auth, new RegExp(`\\n    ${trigger} +=  ?aws_lambda_function\\.cognito_apple_custom_auth\\.arn\\n`))
  const web = auth.slice(auth.indexOf('resource "aws_cognito_user_pool_client" "web"'), auth.indexOf('resource "aws_cognito_user_pool_client" "mobile"'))
  assert.ok(web.length > 0)
  assert.doesNotMatch(web, /"ALLOW_CUSTOM_AUTH"/)
  assert.equal((auth.match(/"ALLOW_CUSTOM_AUTH"/g) || []).length, 1)
  // apple-sign-in.tf: the owner-set values are never overwritten, and the reviewed Lambda shape.
  for (const name of ['private_key', 'team_id', 'key_id']) {
    const block = terraform.slice(terraform.indexOf(`resource "aws_ssm_parameter" "apple_sign_in_${name}"`))
    assert.match(block.slice(0, block.indexOf('\n}\n')), /value       = local\.signup_ssm_placeholder[\s\S]*ignore_changes = \[value\]/, name)
  }
  assert.match(terraform, /runtime          = "nodejs22\.x"\n  handler          = "cognito-apple-custom-auth\.handler"/)
  assert.match(terraform, /timeout     = 5\n  memory_size = 128/)
  assert.match(terraform, /variables = \{\n      APPLE_PROOF_PARAMETER = aws_ssm_parameter\.apple_sign_in_proof_key\.name\n    \}/)
  assert.match(terraform, /retention_in_days = 14/)
})

test('a plan never changes AWS; apply-once applies only the classified plan after the branch and state checks', () => {
  const planOnly = script.indexOf('if [[ "$ACTION" == "plan" ]]; then')
  const moved = script.indexOf('bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1')
  const backup = script.indexOf('echo "STATE_BACKUP_VERSION=$STATE_BACKUP_VERSION"')
  const apply = script.indexOf('terraform -chdir="$APP_DIR" apply -input=false -no-color -lock-timeout=60s "$WORK_DIR/before.tfplan"')
  assert.ok(script.indexOf('CLASSIFICATION="$(classify "$WORK_DIR/before.json")"') < planOnly)
  assert.match(script.slice(planOnly, moved), /echo "APPLE_SIGN_IN_INFRA_PLAN_ONLY_NO_APPLY"\n  exit 0\n/)
  assert.ok(planOnly > 0 && moved > planOnly && backup > moved && apply > backup)
  assert.equal((script.match(/terraform -chdir="\$APP_DIR" apply/g) || []).length, 1)
  assert.doesNotMatch(script, /-auto-approve|terraform[^\n]* destroy|state rm|-replace=|terraform[^\n]* import/)
  // No parameter value is read; no Cognito write outside Terraform.
  assert.doesNotMatch(script, /get-parameter |get-parameters |--with-decryption|WithDecryption|get-secret-value|set -x|xtrace/)
  assert.doesNotMatch(script, /cognito-idp (update|create|delete|admin)|put-parameter/)
  assert.match(script, /^umask 077$/m)
  for (const marker of ['APPLE_SIGN_IN_PLAN_VERIFIED=true', 'APPLE_SIGN_IN_PARAMETERS_VERIFIED=true', 'ECS_EXECUTION_APPLE_SIGN_IN_POLICY_VERIFIED=true', 'APPLE_CUSTOM_AUTH_PROOF_KEY_POLICY_VERIFIED=true', 'APPLE_CUSTOM_AUTH_LAMBDA_VERIFIED=true', 'APPLE_CUSTOM_AUTH_SMOKE_VERIFIED=true', 'USER_POOL_APPLE_TRIGGERS_VERIFIED=true', 'MOBILE_CLIENT_CUSTOM_AUTH_VERIFIED=true', 'WEB_CLIENT_UNCHANGED_VERIFIED=true', 'PUBLIC_SITE_LIVE_VERIFIED=true', 'APPLE_SIGN_IN_INFRA_APPLY_VERIFIED=true']) {
    assert.ok(script.includes(`echo "${marker}"`), marker)
  }
})

test('the workflow is guarded: owner-merged arm, staging-apply approval, exact-head CI, account, moved branch', () => {
  assert.match(workflow, /^name: AWS Sign in with Apple Infra$/m)
  assert.match(workflow, /group: sea-n-shore-apple-sign-in-infra\n  cancel-in-progress: false/)
  assert.match(workflow, /GUARD_FILE: scripts\/aws\/apple-sign-in-infra-action\.txt\n\s+shell: bash\n\s+run: bash scripts\/aws\/arm-commit-guard\.sh/)
  assert.match(workflow, /environment: staging-apply/)
  assert.match(workflow, /plan\|discover\) echo "approval=false" >> "\$GITHUB_OUTPUT" ;;/)
  assert.match(workflow, /Exact-head AWS Infrastructure CI is not green/)
  assert.match(workflow, /apply-once is allowed only from an exact branch push/)
  assert.match(workflow, /git ls-remote origin refs\/heads\/feat\/aws-native-phase-0-1/)
  assert.match(workflow, /\[\[ "\$ACCOUNT_ID" == 310356785722 \]\]/)
  assert.match(workflow, /export APPLE_SIGN_IN_INFRA_EXPECTED_SHA=\{sha\}\n\s+bash scripts\/aws\/apple-sign-in-infra\.sh/)
  assert.match(workflow, /run: node --test scripts\/aws\/apple-sign-in-infra-runner\.test\.mjs/)
  assert.match(workflow, /grep -q 'APPLE_SIGN_IN_PLAN_VERIFIED=true'/)
  assert.match(workflow, /grep -q 'APPLE_SIGN_IN_INFRA_PLAN_ONLY_NO_APPLY'/)
  assert.match(workflow, /grep -q 'APPLE_SIGN_IN_INFRA_APPLY_VERIFIED=true'/)
  const on = workflow.split('\njobs:')[0]
  for (const path of ['infra/aws/app/apple-sign-in.tf', 'infra/aws/app/auth.tf', 'infra/aws/app/lambda/cognito-apple-custom-auth.mjs', 'scripts/aws/check-apple-sign-in-plan.py', 'scripts/aws/apple-sign-in-infra.sh', 'scripts/aws/apple-sign-in-infra-action.txt']) {
    assert.ok(on.includes(`- ${path}\n`), path)
  }
  assert.ok(!on.includes('- infra/aws/app/main.tf\n'), 'no Terraform runner triggers on main.tf')
  assert.match(ci, /run: node --test scripts\/aws\/apple-sign-in-infra-runner\.test\.mjs/)
})

// ---- the classifier ----

function classify(changes) {
  const dir = mkdtempSync(join(tmpdir(), 'apple-sign-in-plan-'))
  try {
    writeFileSync(join(dir, 'plan.json'), JSON.stringify({ resource_changes: changes }))
    return spawnSync('python3', ['-I', classifier, join(dir, 'plan.json')], { encoding: 'utf8' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const change = (address, actions, before, after, afterUnknown = {}) => ({ address, change: { actions, before, after, after_unknown: afterUnknown } })
const randomKey = (extra = {}) => change(RANDOM, ['create'], null, { length: 64, special: false, ...extra }, { result: true, id: true })
const parameter = (address, extra = {}) => change(address, ['create'], null,
  { name: `${PREFIX}/${NAMES[address]}`, type: 'SecureString', tier: 'Standard', data_type: 'text', ...(address === PROOF ? {} : { value: 'set-in-aws-console' }), ...extra },
  { arn: true, id: true, key_id: true, version: true, ...(address === PROOF ? { value: true } : {}) })
const policyDoc = (action, resources) => JSON.stringify({ Version: '2012-10-17', Statement: [{ Sid: 'S', Effect: 'Allow', Action: action, Resource: resources }] })
const EXECUTION_DOC = policyDoc(['ssm:GetParameters'], Object.values(NAMES).map((name) => `${ARN}/${name}`))
const executionPolicy = (actions = ['create'], doc = null, extra = {}) => change(EXECUTION, actions,
  actions[0] === 'create' ? null : { name: 'sea-n-shore-staging-apple-sign-in-parameters', role: 'sea-n-shore-staging-ecs-execution', policy: EXECUTION_DOC },
  { name: 'sea-n-shore-staging-apple-sign-in-parameters', role: 'sea-n-shore-staging-ecs-execution', ...(doc ? { policy: doc } : {}), ...extra },
  doc ? {} : { policy: true, id: true })
const lambdaPolicy = (doc = null, extra = {}) => change(LAMBDA_POLICY, ['create'], null,
  { name: 'sea-n-shore-staging-cognito-apple-custom-auth-proof-key', ...(doc ? { policy: doc } : {}), ...extra },
  { role: true, id: true, ...(doc ? {} : { policy: true }) })
const ASSUME = JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }] })
const role = (extra = {}) => change(ROLE, ['create'], null, { name: FUNCTION, assume_role_policy: ASSUME, ...extra }, { arn: true, id: true, unique_id: true })
const logs = (extra = {}) => change(LOGS, ['create'], null, { policy_arn: 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole', ...extra }, { id: true, role: true })
const logGroup = (extra = {}) => change(LOG_GROUP, ['create'], null, { name: `/aws/lambda/${FUNCTION}`, retention_in_days: 14, ...extra }, { arn: true, id: true })
const lambda = (extra = {}) => change(LAMBDA, ['create'], null, {
  function_name: FUNCTION, runtime: 'nodejs22.x', handler: 'cognito-apple-custom-auth.handler', timeout: 5, memory_size: 128,
  environment: [{ variables: { APPLE_PROOF_PARAMETER: `${PREFIX}/proof-key` } }], vpc_config: [], layers: null, file_system_config: [], ...extra,
}, { arn: true, role: true, environment: [{ variables: {} }] })
const permission = (extra = {}) => change(PERMISSION, ['create'], null, {
  action: 'lambda:InvokeFunction', function_name: FUNCTION, principal: 'cognito-idp.amazonaws.com', source_account: '310356785722',
  source_arn: 'arn:aws:cognito-idp:ap-south-1:310356785722:userpool/*', statement_id: 'AllowCognitoAppleCustomAuth', ...extra,
}, { id: true })
const LAMBDA_CONFIG = {
  pre_sign_up: 'arn:aws:lambda:ap-south-1:310356785722:function:sea-n-shore-staging-cognito-pre-sign-up-link',
  kms_key_id: 'arn:aws:kms:ap-south-1:310356785722:key/k',
  custom_email_sender: [{ lambda_arn: 'arn:aws:lambda:ap-south-1:310356785722:function:sender', lambda_version: 'V1_0' }],
  define_auth_challenge: '', create_auth_challenge: '', verify_auth_challenge_response: '',
}
const pool = ({ unknown = true, after = {}, top = {} } = {}) => change(POOL, ['update'],
  { name: 'sea-n-shore-staging', mfa_configuration: 'OFF', lambda_config: [{ ...LAMBDA_CONFIG }] },
  { name: 'sea-n-shore-staging', mfa_configuration: 'OFF', lambda_config: [{ ...LAMBDA_CONFIG, ...(unknown ? Object.fromEntries(TRIGGERS.map((t) => [t, undefined])) : Object.fromEntries(TRIGGERS.map((t) => [t, FUNCTION_ARN]))), ...after }], ...top },
  { lambda_config: [unknown ? Object.fromEntries(TRIGGERS.map((t) => [t, true])) : {}] })
const mobile = ({ before = ['ALLOW_USER_PASSWORD_AUTH', 'ALLOW_USER_SRP_AUTH'], after = ['ALLOW_CUSTOM_AUTH', 'ALLOW_USER_PASSWORD_AUTH', 'ALLOW_USER_SRP_AUTH'], top = {} } = {}) => change(MOBILE, ['update'],
  { name: 'sea-n-shore-staging-mobile', explicit_auth_flows: before, refresh_token_validity: 3650 },
  { name: 'sea-n-shore-staging-mobile', explicit_auth_flows: after, refresh_token_validity: 3650, ...top })
const ALL = () => [randomKey(), parameter(PROOF), parameter(PRIVATE), parameter(TEAM), parameter(KEY_ID), executionPolicy(), role(), logs(), lambdaPolicy(), logGroup(), lambda(), permission(), pool(), mobile(),
  { address: 'data.archive_file.cognito_apple_custom_auth', mode: 'data', change: { actions: ['read'] } }]

test('accepts exactly the first apply, and no change once applied', () => {
  const first = classify(ALL())
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /^APPLE_SIGN_IN_PLAN=CHANGES$/m)
  assert.match(first.stdout, /^APPLE_SIGN_IN_PLAN_CHANGES=14$/m)
  for (const address of TARGETS) assert.match(first.stdout, new RegExp(`^APPLE_SIGN_IN_CHANGE=${address.replace(/\./g, '\\.')}\\|(create|update)$`, 'm'))
  assert.match(first.stdout, /^APPLE_SIGN_IN_POOL_TRIGGERS_ADDED=define_auth_challenge,create_auth_challenge,verify_auth_challenge_response$/m)
  // Addresses only: never a value, not even the placeholder or an ARN.
  assert.doesNotMatch(first.stdout + first.stderr, /set-in-aws-console|arn:aws/)
  // A known document and known trigger ARNs (a later re-plan) must be exactly right.
  assert.equal(classify([executionPolicy(['create'], EXECUTION_DOC)]).status, 0)
  assert.equal(classify([role(), lambdaPolicy(policyDoc(['ssm:GetParameter'], [`${ARN}/proof-key`]))]).status, 0)
  assert.equal(classify([pool({ unknown: false }), mobile()]).status, 0)
  // Pool fields Cognito updates by itself are allowed alongside.
  const derived = pool()
  derived.change.after.last_modified_date = 'later'
  assert.equal(classify([lambda(), derived]).status, 0, 'last_modified_date may change')
  // A later code-only update of the Lambda.
  const code = change(LAMBDA, ['update'], { source_code_hash: 'a', runtime: 'nodejs22.x' }, { source_code_hash: 'b', runtime: 'nodejs22.x' }, { last_modified: true, version: true })
  assert.equal(classify([code]).status, 0, classify([code]).stderr)
  const done = classify(TARGETS.map((address) => ({ address, change: { actions: ['no-op'] } })))
  assert.equal(done.status, 0, done.stderr)
  assert.equal(done.stdout.trim(), 'APPLE_SIGN_IN_PLAN=NO_CHANGES')
})

test('refuses deletes, replacements, the web client and anything outside the allow-list', () => {
  for (const [changes, reason] of [
    [[change(PROOF, ['delete', 'create'], {}, {})], /the plan changes aws_ssm_parameter\.apple_sign_in_proof_key \['delete', 'create'\]/],
    [[change(PRIVATE, ['update'], {}, {})], /the plan changes/],
    [[change(LAMBDA, ['delete'], {}, null)], /the plan changes/],
    [[change(LAMBDA, ['create', 'delete'], {}, {})], /the plan changes/],
    [[change(ROLE, ['update'], {}, {})], /the plan changes/],
    [[change(PERMISSION, ['delete', 'create'], {}, {})], /the plan changes/],
    [[change(LAMBDA_POLICY, ['update'], {}, {})], /the plan changes/],
    [[change(POOL, ['delete', 'create'], {}, {})], /user pool \['delete', 'create'\] is not an in-place update/],
    [[change(MOBILE, ['delete', 'create'], {}, {})], /mobile client \['delete', 'create'\] is not an in-place update/],
    [[change('aws_cognito_user_pool_client.web', ['update'], {}, {})], /the plan changes aws_cognito_user_pool_client\.web/],
    [[change('aws_lambda_function.cognito_pre_sign_up_link', ['update'], {}, {})], /the plan changes/],
    [[change('aws_lambda_function.cognito_resend_email_sender', ['update'], {}, {})], /the plan changes/],
    [[change('aws_kms_key.cognito_email_sender', ['update'], {}, {})], /the plan changes/],
    [[change('aws_ecs_task_definition.web', ['update'], {}, {})], /the plan changes aws_ecs_task_definition\.web/],
    [[change('aws_iam_role.ecs_execution', ['update'], {}, {})], /the plan changes/],
    [[{ address: 'data.aws_caller_identity.current', mode: 'data', change: { actions: ['read'] } }], /the plan changes/],
    [[parameter(PRIVATE), parameter(PRIVATE)], /appears twice/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0, JSON.stringify(changes))
    assert.match(result.stderr, reason)
  }
})

test('refuses a parameter, policy, role, log group, Lambda or permission that is not the reviewed one', () => {
  for (const [changes, reason] of [
    [[randomKey({ length: 32 })], /64-character/],
    [[randomKey({ special: true })], /64-character/],
    [[parameter(PRIVATE, { name: '/sea-n-shore/staging/other' })], /must be named/],
    [[parameter(TEAM, { type: 'String' })], /standard-tier SecureString/],
    [[parameter(KEY_ID, { tier: 'Advanced' })], /standard-tier SecureString/],
    [[parameter(PRIVATE, { value: 'a-real-looking-secret-value' })], /placeholder value/],
    [[executionPolicy(['create'], policyDoc(['ssm:GetParameters'], [`${ARN}/*`]))], /must be scoped to exactly/],
    [[executionPolicy(['create'], policyDoc(['ssm:GetParameters', 'ssm:GetParameter'], Object.values(NAMES).map((name) => `${ARN}/${name}`)))], /must allow exactly/],
    [[executionPolicy(['create'], null, { role: 'sea-n-shore-staging-ecs-task' })], /must be on sea-n-shore-staging-ecs-execution/],
    [[executionPolicy(['update'], EXECUTION_DOC)], /attributes other than the policy document change/],
    [[role(), lambdaPolicy(policyDoc(['ssm:GetParameter'], [`${ARN}/private-key`]))], /must be scoped to exactly/],
    [[lambdaPolicy()], /must be on sea-n-shore-staging-cognito-apple-custom-auth/],
    [[role(), lambdaPolicy(policyDoc(['ssm:GetParameter', 'kms:Decrypt'], [`${ARN}/proof-key`]))], /must allow exactly/],
    [[lambdaPolicy(null, { name: 'other' })], /must be named/],
    [[role({ assume_role_policy: ASSUME.replace('lambda.amazonaws.com', 'ecs-tasks.amazonaws.com') })], /assumed by Lambda only/],
    [[role({ name: 'other' })], /must be named/],
    [[role({ managed_policy_arns: ['arn:aws:iam::aws:policy/AdministratorAccess'] })], /managed or inline policies/],
    [[logs({ policy_arn: 'arn:aws:iam::aws:policy/AdministratorAccess' })], /AWSLambdaBasicExecutionRole/],
    [[logGroup({ retention_in_days: 0 })], /14-day retention/],
    [[lambda({ runtime: 'nodejs20.x' })], /nodejs22\.x/],
    [[lambda({ timeout: 30 })], /timeout 5/],
    [[lambda({ function_name: 'other' })], /must be named/],
    [[lambda({ environment: [{ variables: { APPLE_PROOF_PARAMETER: `${PREFIX}/proof-key`, EXTRA: 'x' } }] })], /environment must be exactly/],
    [[lambda({ layers: ['arn:aws:lambda:ap-south-1:1:layer:x:1'] })], /no VPC, layers/],
    [[permission({ principal: '*' })], /principal must be the reviewed value/],
    [[permission({ source_arn: '*' })], /source_arn must be the reviewed value/],
    [[change(LAMBDA, ['update'], { runtime: 'nodejs22.x', timeout: 5 }, { runtime: 'nodejs22.x', timeout: 30 })], /changes more than its code: \['timeout'\]/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0, JSON.stringify(changes))
    assert.match(result.stderr, reason)
    assert.doesNotMatch(result.stderr, /a-real-looking-secret-value/)
  }
})

test('refuses a pool or mobile client change beyond the three triggers and ALLOW_CUSTOM_AUTH', () => {
  for (const [changes, reason] of [
    [[pool({ top: { mfa_configuration: 'ON' } })], /changes more than its lambda_config: \['mfa_configuration'\]/],
    [[pool({ after: { pre_sign_up: '' } })], /reaches beyond the custom auth triggers: \['pre_sign_up'\]/],
    [[pool({ after: { custom_email_sender: [] } })], /reaches beyond the custom auth triggers: \['custom_email_sender'\]/],
    [[pool({ unknown: false, after: { define_auth_challenge: 'arn:aws:lambda:ap-south-1:310356785722:function:other' } })], /define_auth_challenge trigger must be the Apple custom auth Lambda/],
    // Unknown trigger values are only acceptable while the Lambda is being created in the same plan.
    [[pool()], /unknown although the Apple Lambda already exists/],
    [[mobile({ after: ['ALLOW_CUSTOM_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH', 'ALLOW_USER_PASSWORD_AUTH', 'ALLOW_USER_SRP_AUTH'] })], /from exactly password \+ SRP to exactly custom auth/],
    [[mobile({ before: ['ALLOW_USER_SRP_AUTH'] })], /from exactly password \+ SRP/],
    [[mobile({ after: ['ALLOW_USER_PASSWORD_AUTH', 'ALLOW_USER_SRP_AUTH'] })], /changes more than its sign-in flows: \[\]/],
    [[mobile({ top: { refresh_token_validity: 30 } })], /changes more than its sign-in flows/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0, JSON.stringify(changes))
    assert.match(result.stderr, reason)
  }
  const taken = pool()
  taken.change.before.lambda_config[0].create_auth_challenge = 'arn:aws:lambda:ap-south-1:310356785722:function:old-sms'
  assert.match(classify([lambda(), taken]).stderr, /create_auth_challenge trigger is already set to another function/)
})

// ---- the runner itself, with AWS, git and Terraform stubbed ----

const STATE = {
  lineage: '197a6fae-9997-636e-e52b-c3ac6da85d90',
  serial: 57,
  resources: [
    { mode: 'managed', type: 'aws_ecs_task_definition', name: 'web', instances: [{ attributes: { container_definitions: JSON.stringify([{ name: 'web', image: 'repo:abc-1' }]) } }] },
    { mode: 'managed', type: 'aws_rds_cluster', name: 'aurora', instances: [{ attributes: { engine_version: '16.6' } }] },
    { mode: 'managed', type: 'aws_lambda_function', name: 'cognito_pre_sign_up_link', instances: [{ attributes: { environment: [{ variables: { SIGNUP_TICKET_MODE: 'report', SIGNUP_TICKET_PARAMETER: '/x' } }] } }] },
    { mode: 'managed', type: 'aws_cognito_user_pool', name: 'app', instances: [{ attributes: { id: 'ap-south-1_POOLIDXYZ' } }] },
    { mode: 'managed', type: 'aws_cognito_user_pool_client', name: 'mobile', instances: [{ attributes: { id: 'mobileclientid0123456789' } }] },
    { mode: 'managed', type: 'aws_cognito_user_pool_client', name: 'web', instances: [{ attributes: { id: 'webclientid0123456789ab' } }] },
  ],
}

function runRunner({ action = 'plan', plan = ALL(), account = '310356785722', head = SHA, branchHead = SHA, applied = false, ticketMode = 'report', webFlowsAfter = null, smokeAnswer = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'apple-sign-in-runner-'))
  try {
    const repo = (path) => new URL(`../../${path}`, import.meta.url).pathname
    for (const file of ['scripts/aws/apple-sign-in-infra.sh', 'scripts/aws/check-apple-sign-in-plan.py', 'scripts/aws/public-site-url.txt']) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      copyFileSync(repo(file), join(root, file))
    }
    // The real host lock, kept inside the fixture instead of /var/tmp.
    mkdirSync(join(root, 'var-tmp'))
    writeFileSync(join(root, 'scripts/aws/bootstrap-terraform-lock.sh'), readFileSync(repo('scripts/aws/bootstrap-terraform-lock.sh'), 'utf8').replaceAll('/var/tmp/', `${root}/var-tmp/`))
    writeFileSync(join(root, 'scripts/aws/branch-head.sh'), `printf '%s\\trefs/heads/feat/aws-native-phase-0-1\\n' ${branchHead}\n`)
    writeFileSync(join(root, 'scripts/aws/apple-sign-in-infra-action.txt'), action === 'plan' ? 'plan\n' : `apply-once ${SHA}\n`)
    mkdirSync(join(root, 'infra/aws/app'), { recursive: true })
    const state = structuredClone(STATE)
    state.resources[2].instances[0].attributes.environment[0].variables.SIGNUP_TICKET_MODE = ticketMode
    writeFileSync(join(root, 'state.json'), JSON.stringify(state))
    writeFileSync(join(root, 'before.json'), JSON.stringify({ resource_changes: plan }))
    writeFileSync(join(root, 'after.json'), JSON.stringify({ resource_changes: TARGETS.map((address) => ({ address, change: { actions: ['no-op'] } })) }))
    if (applied) writeFileSync(join(root, 'applied'), '')
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const stub = (name, body) => { writeFileSync(join(bin, name), `#!/bin/bash\necho "${name} $*" >> "${root}/calls"\n${body}\n`); chmodSync(join(bin, name), 0o755) }
    stub('git', `case "$1 $2" in "rev-parse HEAD") echo ${head} ;; "remote get-url") echo https://github.com/adityaps70/SEA-N-SHORE-CODEX.git ;; "diff --quiet") exit 0 ;; *) exit 1 ;; esac`)
    stub('terraform', `for a in "$@"; do case "$a" in
  init) exit 0 ;;
  plan) for o in "$@"; do [[ "$o" == -out=* ]] && : > "\${o#-out=}"; [[ "$o" == -var-file=* ]] && cp "\${o#-var-file=}" "${root}/variables-seen.json"; done; exit 0 ;;
  show) if [[ -e "${root}/applied" ]]; then cat "${root}/after.json"; else cat "${root}/before.json"; fi; exit 0 ;;
  apply) : > "${root}/applied"; exit 0 ;;
esac; done; exit 1`)
    const executionDoc = `{"Statement":[{"Effect":"Allow","Action":["ssm:GetParameters"],"Resource":[${Object.values(NAMES).map((name) => `"${ARN}/${name}"`).join(',')}]}]}`
    const lambdaDoc = `{"Statement":[{"Effect":"Allow","Action":"ssm:GetParameter","Resource":"${ARN}/proof-key"}]}`
    const triggers = `{"PreSignUp":"arn:pre","DefineAuthChallenge":"${FUNCTION_ARN}","CreateAuthChallenge":"${FUNCTION_ARN}","VerifyAuthChallengeResponse":"${FUNCTION_ARN}"}`
    const webAfter = JSON.stringify(webFlowsAfter ?? ['ALLOW_USER_SRP_AUTH', 'ALLOW_USER_PASSWORD_AUTH'])
    stub('aws', `case "$1 $2" in
  "sts get-caller-identity") echo ${account} ;;
  "s3api get-object") cp "${root}/state.json" "\${@: -1}"; echo '{"VersionId":"state-v1"}' ;;
  "s3api get-bucket-versioning") echo Enabled ;;
  "ssm describe-parameters")
    [[ -e "${root}/applied" ]] && printf '%s\\tSecureString\\tStandard\\t1\\n' ${Object.values(NAMES).map((name) => `${PREFIX}/${name}`).join(' ')}
    exit 0 ;;
  "iam get-role-policy")
    [[ -e "${root}/applied" ]] || exit 254
    case "$*" in *apple-sign-in-parameters*) echo '${executionDoc}' ;; *) echo '${lambdaDoc}' ;; esac ;;
  "lambda get-function-configuration")
    [[ -e "${root}/applied" ]] || exit 254
    case "$*" in *"--query Runtime"*) echo nodejs22.x ;; *) echo '{"Runtime":"nodejs22.x","Handler":"cognito-apple-custom-auth.handler","Timeout":5,"Environment":{"Variables":{"APPLE_PROOF_PARAMETER":"${PREFIX}/proof-key"}}}' ;; esac ;;
  "lambda wait") exit 0 ;;
  "lambda invoke")
    out=""; for a in "$@"; do [[ "$a" == */invoke.json ]] && out="$a"; done
    case "$*" in
      *DefineAuthChallenge*) echo '{"response":{"challengeName":"CUSTOM_CHALLENGE","issueTokens":false,"failAuthentication":false}}' > "$out" ;;
      *) echo '{"response":{"answerCorrect":${smokeAnswer}}}' > "$out" ;;
    esac
    echo None ;;
  "cognito-idp describe-user-pool")
    if [[ -e "${root}/applied" ]]; then echo '${triggers}'; else echo '{"PreSignUp":"arn:pre"}'; fi ;;
  "cognito-idp describe-user-pool-client")
    case "$*" in
      *mobileclientid*) if [[ -e "${root}/applied" ]]; then echo '["ALLOW_USER_SRP_AUTH","ALLOW_CUSTOM_AUTH","ALLOW_USER_PASSWORD_AUTH"]'; else echo '["ALLOW_USER_SRP_AUTH","ALLOW_USER_PASSWORD_AUTH"]'; fi ;;
      *webclientid*) if [[ -e "${root}/applied" ]]; then echo '${webAfter}'; else echo '["ALLOW_USER_SRP_AUTH","ALLOW_USER_PASSWORD_AUTH"]'; fi ;;
      *) exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac`)
    stub('curl', 'echo 200')
    const result = spawnSync('bash', ['scripts/aws/apple-sign-in-infra.sh'], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: root, TMPDIR: join(root, 'var-tmp'), APPLE_SIGN_IN_INFRA_EXPECTED_SHA: SHA },
    })
    const calls = existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8') : ''
    const variables = existsSync(join(root, 'variables-seen.json')) ? JSON.parse(readFileSync(join(root, 'variables-seen.json'), 'utf8')) : null
    return { ...result, calls, variables, applied: existsSync(join(root, 'applied')) }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('plan mode prints addresses and counts, the evidence lines, and changes nothing', () => {
  const run = runRunner()
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.applied, false)
  assert.doesNotMatch(run.calls, /^terraform .* apply /m)
  assert.doesNotMatch(run.calls, /lambda invoke/)
  assert.match(run.calls, /^terraform -chdir=\S+ plan -input=false -no-color -lock-timeout=60s (-target=\S+ ){14}-var-file=/m)
  for (const address of TARGETS) assert.match(run.calls, new RegExp(`-target=${address.replace(/\./g, '\\.')} `))
  assert.deepEqual(run.variables, { image_tag: 'abc-1', site_url: 'https://seanshore.net', aurora_engine_version: '16.6', signup_ticket_mode: 'report' })
  for (const line of ['APPLE_SIGN_IN_PLAN=CHANGES', 'APPLE_SIGN_IN_PLAN_CHANGES=14', 'APPLE_SIGN_IN_PLAN_VERIFIED=true', 'APPLE_SIGN_IN_INFRA_ACTION=plan', 'STATE_SERIAL_BEFORE=57', 'APPLE_SIGN_IN_INFRA_PLAN_ONLY_NO_APPLY']) {
    assert.match(run.stdout, new RegExp(`^${line}$`, 'm'), line)
  }
  assert.match(run.stdout, /^APPLE_SIGN_IN_LIVE_BEFORE parameters=\[\] execution_policy="missing" lambda_policy="missing" lambda=missing pool_triggers=\{"define":false,"create":false,"verify":false,"pre_sign_up":true\} mobile_flows=\["ALLOW_USER_PASSWORD_AUTH","ALLOW_USER_SRP_AUTH"\] web_flows=\["ALLOW_USER_PASSWORD_AUTH","ALLOW_USER_SRP_AUTH"\]$/m)
  assert.match(run.stdout, /^PLAN_SHA256=[0-9a-f]{64}$/m)
  // No pool or client id, no placeholder, no ARN in the output.
  assert.doesNotMatch(run.stdout + run.stderr, /POOLIDXYZ|mobileclientid|webclientid|set-in-aws-console|arn:aws/)
  assert.doesNotMatch(run.stdout, /STATE_BACKUP_VERSION|APPLY_VERIFIED/)
  assert.doesNotMatch(run.calls, /branch-head|get-bucket-versioning|get-parameter |decryption/)
  // An enforced ticket mode in state is passed through unchanged.
  assert.equal(runRunner({ ticketMode: 'enforce' }).variables.signup_ticket_mode, 'enforce')
  const odd = runRunner({ ticketMode: 'off' })
  assert.notEqual(odd.status, 0)
  assert.doesNotMatch(odd.calls, /^terraform /m)
})

test('refuses before any change: a refused plan, a different commit, another account, or a moved branch', () => {
  const refused = runRunner({ action: 'apply-once', plan: [...ALL(), change('aws_cognito_user_pool_client.web', ['update'], {}, {})] })
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /Refusing: the plan changes/)
  assert.equal(refused.applied, false)

  const otherHead = runRunner({ head: 'b'.repeat(40) })
  assert.notEqual(otherHead.status, 0)
  assert.doesNotMatch(otherHead.calls, /^(aws|terraform) /m)

  const otherAccount = runRunner({ account: '111111111111' })
  assert.notEqual(otherAccount.status, 0)
  assert.doesNotMatch(otherAccount.calls, /^terraform /m)

  const moved = runRunner({ action: 'apply-once', branchHead: 'c'.repeat(40) })
  assert.notEqual(moved.status, 0)
  assert.match(moved.stderr, /Branch moved after the Sign in with Apple run started/)
  assert.equal(moved.applied, false)
})

test('apply-once applies the classified plan once and verifies the live result, ids never printed', () => {
  const run = runRunner({ action: 'apply-once' })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.applied, true)
  assert.equal((run.calls.match(/^terraform .* apply /gm) || []).length, 1)
  assert.match(run.calls, /^terraform -chdir=\S+ apply -input=false -no-color -lock-timeout=60s \S+\/before\.tfplan$/m)
  for (const line of ['STATE_BACKUP_VERSION=state-v1', 'APPLE_SIGN_IN_PARAMETERS_VERIFIED=true', 'ECS_EXECUTION_APPLE_SIGN_IN_POLICY_VERIFIED=true', 'APPLE_CUSTOM_AUTH_PROOF_KEY_POLICY_VERIFIED=true', 'APPLE_CUSTOM_AUTH_LAMBDA_VERIFIED=true', 'APPLE_CUSTOM_AUTH_SMOKE_VERIFIED=true', 'USER_POOL_APPLE_TRIGGERS_VERIFIED=true', 'MOBILE_CLIENT_CUSTOM_AUTH_VERIFIED=true', 'WEB_CLIENT_UNCHANGED_VERIFIED=true', 'PUBLIC_SITE_LIVE_VERIFIED=true', 'APPLE_SIGN_IN_INFRA_APPLY_VERIFIED=true']) {
    assert.match(run.stdout, new RegExp(`^${line}$`, 'm'), line)
  }
  assert.match(run.stdout, /^APPLE_SIGN_IN_LIVE_AFTER parameters=\[(\/sea-n-shore\/staging\/apple-sign-in\/[a-z-]+:SecureString:Standard:v1 ?){4}\] execution_policy=\["ssm:GetParameters"\] lambda_policy=\["ssm:GetParameter"\] lambda=nodejs22\.x pool_triggers=\{"define":true,"create":true,"verify":true,"pre_sign_up":true\} mobile_flows=\["ALLOW_CUSTOM_AUTH","ALLOW_USER_PASSWORD_AUTH","ALLOW_USER_SRP_AUTH"\] web_flows=\["ALLOW_USER_PASSWORD_AUTH","ALLOW_USER_SRP_AUTH"\]$/m)
  assert.equal((run.calls.match(/^aws lambda invoke /gm) || []).length, 2)
  assert.doesNotMatch(run.stdout + run.stderr, /POOLIDXYZ|mobileclientid|webclientid|set-in-aws-console/)
  assert.doesNotMatch(run.calls, /get-parameter |--with-decryption|cognito-idp (update|admin)/)

  // The live checks refuse: a Lambda that accepts a wrong answer, or a web client whose flows changed.
  const lax = runRunner({ action: 'apply-once', smokeAnswer: true })
  assert.notEqual(lax.status, 0)
  assert.match(lax.stderr, /did not refuse a wrong answer/)
  const web = runRunner({ action: 'apply-once', webFlowsAfter: ['ALLOW_CUSTOM_AUTH', 'ALLOW_USER_PASSWORD_AUTH', 'ALLOW_USER_SRP_AUTH'] })
  assert.notEqual(web.status, 0)
  assert.match(web.stderr, /web client's sign-in flows changed/)
})

test('once applied, plan and apply-once both stop at "already applied" and change nothing', () => {
  for (const action of ['plan', 'apply-once']) {
    const done = runRunner({ action, applied: true })
    assert.equal(done.status, 0, done.stderr)
    assert.match(done.stdout, /^APPLE_SIGN_IN_PLAN=NO_CHANGES$/m)
    assert.match(done.stdout, /^APPLE_SIGN_IN_ALREADY_APPLIED=true$/m)
    assert.doesNotMatch(done.calls, /^terraform .* apply |lambda invoke/m)
  }
})
