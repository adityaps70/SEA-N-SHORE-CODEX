// Sign-up protection (owner, 1 Dec): the guarded runner for infra/aws/app/signup-protection.tf. A targeted plan of
// exactly the new parameters, their two read policies and the PreSignUp Lambda; the classifier refuses anything else
// (deletes and replacements too); a plan never applies; apply-once applies only the classified plan after the
// exact-head, account and branch checks. No parameter value is ever read or printed.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { guardAction } from './guard-value.mjs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const script = read('./signup-protection-infra.sh')
const workflow = read('../../.github/workflows/aws-signup-protection-infra.yml')
const ci = read('../../.github/workflows/aws-infra-ci.yml')
const terraform = read('../../infra/aws/app/signup-protection.tf')
const auth = read('../../infra/aws/app/auth.tf')
const classifier = new URL('./check-signup-protection-plan.py', import.meta.url).pathname

const SHA = 'a'.repeat(40)
const PREFIX = '/sea-n-shore/staging/signup'
const ARN = 'arn:aws:ssm:ap-south-1:310356785722:parameter/sea-n-shore/staging/signup'
const RANDOM = 'random_password.signup_ticket_key'
const TURNSTILE = 'aws_ssm_parameter.signup_turnstile_secret'
const TEST_RUN = 'aws_ssm_parameter.signup_test_run_key'
const TICKET = 'aws_ssm_parameter.signup_ticket_key'
const EXECUTION_POLICY = 'aws_iam_role_policy.ecs_execution_signup_parameters'
const LAMBDA_POLICY = 'aws_iam_role_policy.cognito_pre_sign_up_ticket_key'
const LAMBDA = 'aws_lambda_function.cognito_pre_sign_up_link'
const ARCHIVE = 'data.archive_file.cognito_pre_sign_up_link'
const TARGETS = [RANDOM, TURNSTILE, TEST_RUN, TICKET, EXECUTION_POLICY, LAMBDA_POLICY, LAMBDA]

test('guard reads plan or apply-once, exact-head SHA, staging account, host lock, and the exact targets', () => {
  assert.ok(['plan', 'apply-once'].includes(guardAction(read('./signup-protection-infra-action.txt'))))
  assert.match(script, /^EXPECTED_ACCOUNT="310356785722"$/m)
  assert.match(script, /\[\[ "\$\{SIGNUP_PROTECTION_INFRA_EXPECTED_SHA:-\}" =~ \^\[0-9a-f\]\{40\}\$ \]\]/)
  assert.match(script, /\[\[ "\$\(git rev-parse HEAD\)" == "\$SIGNUP_PROTECTION_INFRA_EXPECTED_SHA" \]\]/)
  assert.match(script, /\[\[ "\$\(git remote get-url origin\)" == "https:\/\/github\.com\/adityaps70\/SEA-N-SHORE-CODEX\.git" \]\]/)
  assert.match(script, /git diff --quiet HEAD -- infra\/aws\/app scripts\/aws\/signup-protection-infra\.sh scripts\/aws\/check-signup-protection-plan\.py "\$ACTION_FILE" "\$SITE_URL_FILE"/)
  assert.match(script, /\[\[ "\$\(aws sts get-caller-identity --query Account --output text\)" == "\$EXPECTED_ACCOUNT" \]\]/)
  const account = script.search(/get-caller-identity/)
  const lock = script.indexOf('source scripts/aws/bootstrap-terraform-lock.sh')
  assert.ok(account > 0 && lock > account && lock < script.indexOf('terraform '), 'host lock right after the account check, before Terraform')
  assert.match(script, /jq -e '\.lineage == "197a6fae-9997-636e-e52b-c3ac6da85d90"'/)
  assert.match(script, /case "\$ACTION" in plan\|apply-once\) ;;/)
  assert.deepEqual(/TARGETS=\(\n((?:  .+\n)+)\)/.exec(script)[1].trim().split(/\n\s*/), TARGETS)
  assert.match(script, /terraform_plan_bounded "\$WORK_DIR\/\$1\.log" -chdir="\$APP_DIR" plan /)
  assert.match(script, /^SIGNUP_TICKET_MODE="report"$/m)
  assert.match(script, /'signup_ticket_mode': ticket_mode,/)
})

test('the targets and the allow-list name the resources signup-protection.tf and auth.tf really declare', () => {
  for (const address of TARGETS) {
    const [type, name] = address.split('.')
    assert.match(terraform + auth, new RegExp(`resource "${type}" "${name}" \\{`), address)
  }
  assert.match(auth, new RegExp(`data "archive_file" "cognito_pre_sign_up_link" \\{`))
  assert.match(auth, /SIGNUP_TICKET_PARAMETER = aws_ssm_parameter\.signup_ticket_key\.name\n\s+SIGNUP_TICKET_MODE\s+= var\.signup_ticket_mode/)
  assert.match(terraform, /name = "\$\{local\.name_prefix\}-signup-parameters"\n  role = aws_iam_role\.ecs_execution\.id/)
  assert.match(terraform, /name = "\$\{local\.name_prefix\}-cognito-pre-sign-up-ticket-key"\n  role = aws_iam_role\.cognito_pre_sign_up_link\.id/)
  const checker = readFileSync(classifier, 'utf8')
  for (const address of [...TARGETS, ARCHIVE]) assert.ok(checker.includes(`'${address}'`), address)
  assert.match(checker, /'name': 'sea-n-shore-staging-signup-parameters',\n\s+'role': 'sea-n-shore-staging-ecs-execution',\n\s+'actions': \['ssm:GetParameters'\],/)
  assert.match(checker, /'name': 'sea-n-shore-staging-cognito-pre-sign-up-ticket-key',\n\s+'role': 'sea-n-shore-staging-cognito-pre-sign-up-link',\n\s+'actions': \['ssm:GetParameter'\],/)
})

test('a plan never applies; apply-once applies only the classified plan after the branch and state checks', () => {
  const planOnly = script.indexOf('if [[ "$ACTION" == "plan" ]]; then')
  const moved = script.indexOf('bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1')
  const backup = script.indexOf('echo "STATE_BACKUP_VERSION=$STATE_BACKUP_VERSION"')
  const apply = script.indexOf('terraform -chdir="$APP_DIR" apply -input=false -no-color -lock-timeout=60s "$WORK_DIR/before.tfplan"')
  assert.ok(script.indexOf('CLASSIFICATION="$(classify "$WORK_DIR/before.json")"') < planOnly)
  assert.match(script.slice(planOnly, moved), /echo "SIGNUP_PROTECTION_INFRA_PLAN_ONLY_NO_APPLY"\n  exit 0\n/)
  assert.ok(planOnly > 0 && moved > planOnly && backup > moved && apply > backup)
  assert.equal((script.match(/terraform -chdir="\$APP_DIR" apply/g) || []).length, 1)
  assert.doesNotMatch(script, /-auto-approve|terraform[^\n]* destroy|state rm|-replace=/)
  // Names, types and versions only: no parameter value, no decryption.
  assert.doesNotMatch(script, /get-parameter |get-parameters |--with-decryption|WithDecryption|get-secret-value/)
  for (const marker of ['SIGNUP_PROTECTION_PLAN_VERIFIED=true', 'SIGNUP_PROTECTION_PARAMETERS_VERIFIED=true', 'ECS_EXECUTION_SIGNUP_POLICY_VERIFIED=true', 'PRE_SIGN_UP_TICKET_KEY_POLICY_VERIFIED=true', 'PUBLIC_SITE_LIVE_VERIFIED=true', 'SIGNUP_PROTECTION_INFRA_APPLY_VERIFIED=true']) {
    assert.ok(script.includes(`echo "${marker}"`), marker)
  }
})

test('the workflow is guarded: owner-merged arm, staging-apply approval, exact-head CI, account, moved branch', () => {
  assert.match(workflow, /^name: AWS Sign-up Protection Infra$/m)
  assert.match(workflow, /group: sea-n-shore-signup-protection-infra\n  cancel-in-progress: false/)
  assert.match(workflow, /GUARD_FILE: scripts\/aws\/signup-protection-infra-action\.txt\n\s+shell: bash\n\s+run: bash scripts\/aws\/arm-commit-guard\.sh/)
  assert.match(workflow, /environment: staging-apply/)
  assert.match(workflow, /plan\|discover\) echo "approval=false" >> "\$GITHUB_OUTPUT" ;;/)
  assert.match(workflow, /Exact-head AWS Infrastructure CI is not green/)
  assert.match(workflow, /apply-once is allowed only from an exact branch push/)
  assert.match(workflow, /git ls-remote origin refs\/heads\/feat\/aws-native-phase-0-1/)
  assert.match(workflow, /\[\[ "\$ACCOUNT_ID" == 310356785722 \]\]/)
  assert.match(workflow, /export SIGNUP_PROTECTION_INFRA_EXPECTED_SHA=\{sha\}\n\s+bash scripts\/aws\/signup-protection-infra\.sh/)
  assert.match(workflow, /run: node --test scripts\/aws\/signup-protection-infra-runner\.test\.mjs/)
  assert.match(workflow, /grep -q 'SIGNUP_PROTECTION_PLAN_VERIFIED=true'/)
  assert.match(workflow, /grep -q 'SIGNUP_PROTECTION_INFRA_PLAN_ONLY_NO_APPLY'/)
  assert.match(workflow, /grep -q 'SIGNUP_PROTECTION_INFRA_APPLY_VERIFIED=true'/)
  const on = workflow.split('\njobs:')[0]
  for (const path of ['infra/aws/app/signup-protection.tf', 'infra/aws/app/auth.tf', 'infra/aws/app/lambda/cognito-pre-sign-up-link.mjs', 'scripts/aws/check-signup-protection-plan.py', 'scripts/aws/signup-protection-infra.sh', 'scripts/aws/signup-protection-infra-action.txt']) {
    assert.ok(on.includes(`- ${path}\n`), path)
  }
  assert.ok(!on.includes('- infra/aws/app/main.tf\n'), 'no Terraform runner triggers on main.tf')
  assert.match(ci, /run: node --test scripts\/aws\/signup-protection-infra-runner\.test\.mjs/)
})

// ---- the classifier ----

function classify(changes, mode = 'report') {
  const dir = mkdtempSync(join(tmpdir(), 'signup-plan-'))
  try {
    writeFileSync(join(dir, 'plan.json'), JSON.stringify({ resource_changes: changes }))
    return spawnSync('python3', ['-I', classifier, join(dir, 'plan.json'), mode], { encoding: 'utf8' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const change = (address, actions, before, after, afterUnknown = {}) => ({ address, change: { actions, before, after, after_unknown: afterUnknown } })
const parameter = (address, name, extra = {}) => change(address, ['create'], null,
  { name: `${PREFIX}/${name}`, type: 'SecureString', tier: 'Standard', data_type: 'text', value: name === 'ticket-key' ? null : 'set-in-aws-console', ...extra },
  { arn: true, id: true, key_id: true, version: true, ...(name === 'ticket-key' ? { value: true } : {}) })
const policyDoc = (action, resources) => JSON.stringify({ Version: '2012-10-17', Statement: [{ Sid: 'S', Effect: 'Allow', Action: action, Resource: resources }] })
const EXECUTION_DOC = policyDoc(['ssm:GetParameters'], [`${ARN}/turnstile-secret`, `${ARN}/ticket-key`, `${ARN}/test-run-key`])
const LAMBDA_DOC = policyDoc(['ssm:GetParameter'], `${ARN}/ticket-key`)
const executionPolicy = (actions = ['create'], doc = null, extra = {}) => change(EXECUTION_POLICY, actions,
  actions[0] === 'create' ? null : { name: 'sea-n-shore-staging-signup-parameters', role: 'sea-n-shore-staging-ecs-execution', policy: EXECUTION_DOC },
  { name: 'sea-n-shore-staging-signup-parameters', role: 'sea-n-shore-staging-ecs-execution', ...(doc ? { policy: doc } : {}), ...extra },
  doc ? {} : { policy: true, id: true })
const lambdaPolicy = (doc = null) => change(LAMBDA_POLICY, ['create'], null,
  { name: 'sea-n-shore-staging-cognito-pre-sign-up-ticket-key', role: 'sea-n-shore-staging-cognito-pre-sign-up-link', ...(doc ? { policy: doc } : {}) },
  doc ? {} : { policy: true, id: true })
const ENV = { SIGNUP_TICKET_PARAMETER: `${PREFIX}/ticket-key`, SIGNUP_TICKET_MODE: 'report' }
const lambda = (afterExtra = {}, actions = ['update'], unknown = { last_modified: true, version: true, qualified_arn: true }) => change(LAMBDA, actions,
  { function_name: 'f', memory_size: 128, timeout: 10, reserved_concurrent_executions: 25, source_code_hash: 'old', environment: [], last_modified: 'x', version: '$LATEST' },
  { function_name: 'f', memory_size: 128, timeout: 10, reserved_concurrent_executions: 25, source_code_hash: 'new', environment: [{ variables: ENV }], ...afterExtra },
  unknown)
const ALL = () => [
  { address: ARCHIVE, change: { actions: ['read'], before: null, after: {} } },
  change(RANDOM, ['create'], null, { length: 64, special: false }, { result: true, id: true }),
  parameter(TURNSTILE, 'turnstile-secret'),
  parameter(TEST_RUN, 'test-run-key'),
  parameter(TICKET, 'ticket-key'),
  executionPolicy(),
  lambdaPolicy(),
  lambda(),
]

test('accepts exactly the first apply (creates, the two policies, code and environment), and no change once applied', () => {
  const first = classify(ALL())
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /^SIGNUP_PROTECTION_PLAN=CHANGES$/m)
  assert.match(first.stdout, /^SIGNUP_PROTECTION_PLAN_CHANGES=7$/m)
  for (const address of TARGETS) assert.match(first.stdout, new RegExp(`^SIGNUP_PROTECTION_CHANGE=${address.replace(/\./g, '\\.')}\\|(create|update)$`, 'm'))
  assert.match(first.stdout, /^SIGNUP_PROTECTION_LAMBDA_CHANGES=environment,source_code_hash$/m)
  // Addresses and attribute names only: never a value, not even the placeholder.
  assert.doesNotMatch(first.stdout + first.stderr, /set-in-aws-console|\/sea-n-shore\/staging\/signup\/ticket-key/)
  // Known policy documents (the parameters already exist) must be exactly right.
  assert.equal(classify([executionPolicy(['create'], EXECUTION_DOC), lambdaPolicy(LAMBDA_DOC)]).status, 0)
  assert.match(classify([executionPolicy(['update'], EXECUTION_DOC)]).stderr, /attributes other than the policy document change/, 'an update must change the document and only it')
  const done = classify([{ address: ARCHIVE, change: { actions: ['read'] } }, ...TARGETS.map((address) => ({ address, change: { actions: ['no-op'] } }))])
  assert.equal(done.status, 0, done.stderr)
  assert.equal(done.stdout.trim(), 'SIGNUP_PROTECTION_PLAN=NO_CHANGES')
  // enforce only when the runner passes it.
  const enforce = classify([lambda({ environment: [{ variables: { ...ENV, SIGNUP_TICKET_MODE: 'enforce' } }] })], 'enforce')
  assert.equal(enforce.status, 0, enforce.stderr)
})

test('refuses deletes, replacements and anything outside the allow-list', () => {
  for (const [changes, reason] of [
    [[change(TICKET, ['delete', 'create'], {}, {})], /the plan changes aws_ssm_parameter\.signup_ticket_key \['delete', 'create'\]/],
    [[change(TURNSTILE, ['delete'], {}, null)], /the plan changes/],
    [[change(TEST_RUN, ['update'], {}, {})], /the plan changes/],
    [[change(RANDOM, ['create', 'delete'], {}, {})], /the plan changes/],
    [[change(EXECUTION_POLICY, ['delete'], {}, null)], /the plan changes/],
    [[change(LAMBDA_POLICY, ['delete', 'create'], {}, {})], /the plan changes/],
    [[lambda({}, ['delete', 'create'])], /not an in-place update/],
    [[change('aws_ecs_task_definition.web', ['create'], null, {})], /the plan changes aws_ecs_task_definition\.web/],
    [[change('aws_iam_role.ecs_execution', ['update'], {}, {})], /the plan changes/],
    [[change('aws_lambda_function.realtime_fanout', ['update'], {}, {})], /the plan changes/],
    [[{ address: ARCHIVE, change: { actions: ['create'] } }], /the plan changes/],
    [[{ address: 'data.archive_file.realtime_fanout', change: { actions: ['read'] } }], /the plan changes/],
    [[lambda(), lambda()], /appears twice/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0, JSON.stringify(changes))
    assert.match(result.stderr, reason)
  }
})

test('refuses a parameter or random_password that is not the declared one', () => {
  for (const [changes, reason] of [
    [[parameter(TURNSTILE, 'turnstile-secret', { name: '/sea-n-shore/staging/other' })], /must be named/],
    [[parameter(TICKET, 'ticket-key', { type: 'String' })], /standard-tier SecureString/],
    [[parameter(TEST_RUN, 'test-run-key', { tier: 'Advanced' })], /standard-tier SecureString/],
    [[parameter(TURNSTILE, 'turnstile-secret', { value: 'a-real-looking-secret-value' })], /placeholder value/],
    [[change(RANDOM, ['create'], null, { length: 16, special: false })], /64-character/],
    [[change(RANDOM, ['create'], null, { length: 64, special: true })], /64-character/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, reason)
    assert.doesNotMatch(result.stderr, /a-real-looking-secret-value/)
  }
  const keyed = parameter(TICKET, 'ticket-key', { key_id: 'arn:aws:kms:ap-south-1:310356785722:key/x' })
  keyed.change.after_unknown.key_id = false
  assert.match(classify([keyed]).stderr, /aws\/ssm key/)
})

test('refuses a policy that is wider, elsewhere, or changes more than its document', () => {
  for (const [changes, reason] of [
    [[executionPolicy(['create'], policyDoc(['ssm:GetParameters', 'ssm:GetParameter'], [`${ARN}/turnstile-secret`, `${ARN}/ticket-key`, `${ARN}/test-run-key`]))], /must allow exactly/],
    [[executionPolicy(['create'], policyDoc(['ssm:GetParameters'], [`${ARN}/*`]))], /must be scoped to exactly/],
    [[lambdaPolicy(policyDoc(['ssm:GetParameter'], [`${ARN}/ticket-key`, `${ARN}/turnstile-secret`]))], /must be scoped to exactly/],
    [[lambdaPolicy(policyDoc(['ssm:*'], `${ARN}/ticket-key`))], /must allow exactly/],
    [[executionPolicy(['create'], null, { role: 'sea-n-shore-staging-ecs-task' })], /must be sea-n-shore-staging-signup-parameters on sea-n-shore-staging-ecs-execution/],
    [[executionPolicy(['update'], EXECUTION_DOC, { name: 'renamed' })], /must be/],
    [[executionPolicy(['update'], null)], /unknown values/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, reason)
  }
})

test('the PreSignUp Lambda may change only its code and exactly the two environment variables', () => {
  for (const [changes, reason, mode] of [
    [[lambda({ memory_size: 512 })], /changes more than its code and environment: \['memory_size'\]/],
    [[lambda({ reserved_concurrent_executions: 50 })], /changes more than its code and environment/],
    [[lambda({ role: 'other' })], /changes more than its code and environment/],
    [[lambda({ environment: [{ variables: { ...ENV, EXTRA: 'x' } }] })], /environment must be exactly \['SIGNUP_TICKET_MODE', 'SIGNUP_TICKET_PARAMETER'\]/],
    [[lambda({ environment: [{ variables: { ...ENV, SIGNUP_TICKET_PARAMETER: '/elsewhere' } }] })], /environment must be exactly/],
    [[lambda({ environment: [{ variables: { ...ENV, SIGNUP_TICKET_MODE: 'enforce' } }] })], /mode report/],
    [[lambda({}, ['update'], { last_modified: true, environment: [{ variables: true }] })], /environment has unknown values/],
    [[lambda({ source_code_hash: 'old', environment: [] }, ['update'], {})], /neither its code nor its environment/],
    [[lambda({})], /unsupported ticket mode/, 'off'],
  ]) {
    const result = classify(changes, mode)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, reason)
    assert.doesNotMatch(result.stderr, /\/elsewhere/, 'variable names only, never values')
  }
})

// ---- the runner itself, with AWS, git and Terraform stubbed ----

const STATE = {
  lineage: '197a6fae-9997-636e-e52b-c3ac6da85d90',
  serial: 41,
  resources: [
    { mode: 'managed', type: 'aws_ecs_task_definition', name: 'web', instances: [{ attributes: { container_definitions: JSON.stringify([{ name: 'web', image: 'repo:abc-1' }]) } }] },
    { mode: 'managed', type: 'aws_rds_cluster', name: 'aurora', instances: [{ attributes: { engine_version: '16.6' } }] },
  ],
}

function runRunner({ action = 'plan', plan = ALL(), account = '310356785722', head = SHA, branchHead = SHA } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'signup-runner-'))
  try {
    const repo = (path) => new URL(`../../${path}`, import.meta.url).pathname
    for (const file of ['scripts/aws/signup-protection-infra.sh', 'scripts/aws/check-signup-protection-plan.py', 'scripts/aws/public-site-url.txt']) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      copyFileSync(repo(file), join(root, file))
    }
    // The real host lock, kept inside the fixture instead of /var/tmp.
    mkdirSync(join(root, 'var-tmp'))
    writeFileSync(join(root, 'scripts/aws/bootstrap-terraform-lock.sh'), readFileSync(repo('scripts/aws/bootstrap-terraform-lock.sh'), 'utf8').replaceAll('/var/tmp/', `${root}/var-tmp/`))
    writeFileSync(join(root, 'scripts/aws/branch-head.sh'), `printf '%s\\trefs/heads/feat/aws-native-phase-0-1\\n' ${branchHead}\n`)
    writeFileSync(join(root, 'scripts/aws/signup-protection-infra-action.txt'), action === 'plan' ? 'plan\n' : `apply-once ${SHA}\n`)
    mkdirSync(join(root, 'infra/aws/app'), { recursive: true })
    writeFileSync(join(root, 'state.json'), JSON.stringify(STATE))
    writeFileSync(join(root, 'before.json'), JSON.stringify({ resource_changes: plan }))
    writeFileSync(join(root, 'after.json'), JSON.stringify({ resource_changes: TARGETS.map((address) => ({ address, change: { actions: ['no-op'] } })) }))
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const stub = (name, body) => { writeFileSync(join(bin, name), `#!/bin/bash\necho "${name} $*" >> "${root}/calls"\n${body}\n`); chmodSync(join(bin, name), 0o755) }
    stub('git', `case "$1 $2" in "rev-parse HEAD") echo ${head} ;; "remote get-url") echo https://github.com/adityaps70/SEA-N-SHORE-CODEX.git ;; "diff --quiet") exit 0 ;; *) exit 1 ;; esac`)
    stub('terraform', `for a in "$@"; do case "$a" in
  init) exit 0 ;;
  plan) for o in "$@"; do [[ "$o" == -out=* ]] && : > "\${o#-out=}"; done; exit 0 ;;
  show) if [[ -e "${root}/applied" ]]; then cat "${root}/after.json"; else cat "${root}/before.json"; fi; exit 0 ;;
  apply) : > "${root}/applied"; exit 0 ;;
esac; done; exit 1`)
    const policies = `{"Statement":[{"Effect":"Allow","Action":["ssm:GetParameters"],"Resource":["${ARN}/turnstile-secret","${ARN}/ticket-key","${ARN}/test-run-key"]}]}`
    const lambdaDoc = `{"Statement":[{"Effect":"Allow","Action":"ssm:GetParameter","Resource":"${ARN}/ticket-key"}]}`
    stub('aws', `case "$1 $2" in
  "sts get-caller-identity") echo ${account} ;;
  "s3api get-object") cp "${root}/state.json" "\${@: -1}"; echo '{"VersionId":"state-v1"}' ;;
  "s3api get-bucket-versioning") echo Enabled ;;
  "ssm describe-parameters") [[ -e "${root}/applied" ]] && printf '%s\\tSecureString\\tStandard\\t1\\n' ${PREFIX}/test-run-key ${PREFIX}/ticket-key ${PREFIX}/turnstile-secret ;;
  "iam get-role-policy") [[ -e "${root}/applied" ]] || exit 254; if [[ "$*" == *signup-parameters* ]]; then echo '${policies}'; else echo '${lambdaDoc}'; fi ;;
  "lambda get-function-configuration") if [[ -e "${root}/applied" ]]; then printf '${PREFIX}/ticket-key\\treport\\n'; else printf 'None\\tNone\\n'; fi ;;
  "lambda wait") exit 0 ;;
  *) exit 1 ;;
esac`)
    stub('curl', 'echo 200')
    const result = spawnSync('bash', ['scripts/aws/signup-protection-infra.sh'], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: root, TMPDIR: join(root, 'var-tmp'), SIGNUP_PROTECTION_INFRA_EXPECTED_SHA: SHA },
    })
    const calls = existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8') : ''
    return { ...result, calls, applied: existsSync(join(root, 'applied')) }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('plan mode prints addresses and counts, the evidence lines, and never applies', () => {
  const run = runRunner()
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.applied, false)
  assert.doesNotMatch(run.calls, /^terraform .* apply /m)
  assert.match(run.calls, /^terraform -chdir=\S+ plan -input=false -no-color -lock-timeout=60s (-target=\S+ ){7}-var-file=/m)
  for (const address of TARGETS) assert.match(run.calls, new RegExp(`-target=${address.replace(/\./g, '\\.')} `))
  for (const line of ['SIGNUP_PROTECTION_PLAN=CHANGES', 'SIGNUP_PROTECTION_PLAN_CHANGES=7', 'SIGNUP_PROTECTION_PLAN_VERIFIED=true', 'SIGNUP_PROTECTION_INFRA_ACTION=plan', 'SIGNUP_PROTECTION_TICKET_MODE=report', 'STATE_SERIAL_BEFORE=41', 'SIGNUP_PROTECTION_INFRA_PLAN_ONLY_NO_APPLY']) {
    assert.match(run.stdout, new RegExp(`^${line}$`, 'm'), line)
  }
  assert.match(run.stdout, /^SIGNUP_PROTECTION_LIVE_BEFORE parameters=\[\] execution_policy="missing" lambda_policy="missing" lambda_env=None,None$/m)
  assert.match(run.stdout, /^PLAN_SHA256=[0-9a-f]{64}$/m)
  assert.doesNotMatch(run.stdout, /set-in-aws-console|STATE_BACKUP_VERSION|APPLY_VERIFIED/)
  assert.doesNotMatch(run.calls, /branch-head|get-bucket-versioning|get-parameter |decryption/)
})

test('refuses before any apply: a refused plan, a different commit, or another account', () => {
  const refused = runRunner({ action: 'apply-once', plan: [...ALL(), change('aws_ecs_task_definition.web', ['update'], {}, {})] })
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
  assert.match(moved.stderr, /Branch moved after the sign-up protection run started/)
  assert.equal(moved.applied, false)
})

test('apply-once applies the classified plan, re-plans to no change and verifies the live resources', () => {
  const run = runRunner({ action: 'apply-once' })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.applied, true)
  assert.equal((run.calls.match(/^terraform .* apply /gm) || []).length, 1)
  assert.match(run.calls, /^terraform -chdir=\S+ apply -input=false -no-color -lock-timeout=60s \S+\/before\.tfplan$/m)
  for (const line of ['STATE_BACKUP_VERSION=state-v1', 'SIGNUP_PROTECTION_PARAMETERS_VERIFIED=true', 'ECS_EXECUTION_SIGNUP_POLICY_VERIFIED=true', 'PRE_SIGN_UP_TICKET_KEY_POLICY_VERIFIED=true', 'PUBLIC_SITE_LIVE_VERIFIED=true', 'SIGNUP_PROTECTION_INFRA_APPLY_VERIFIED=true']) {
    assert.match(run.stdout, new RegExp(`^${line}$`, 'm'), line)
  }
  assert.match(run.stdout, /^SIGNUP_PROTECTION_LIVE_AFTER parameters=\[\/sea-n-shore\/staging\/signup\/test-run-key:SecureString:Standard:v1 \S+ \S+\] execution_policy=\["ssm:GetParameters"\] lambda_policy=\["ssm:GetParameter"\] lambda_env=\/sea-n-shore\/staging\/signup\/ticket-key,report$/m)
})
