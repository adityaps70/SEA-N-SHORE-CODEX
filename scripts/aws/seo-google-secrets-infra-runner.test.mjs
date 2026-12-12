// SEO round 1 (10): the guarded runner for infra/aws/app/seo-google-secrets.tf. A targeted plan of exactly the four
// owner-set parameters and the execution role's read policy; the classifier refuses anything else (deletes and
// replacements too); a plan never changes AWS; apply-once applies only the classified plan after the exact-head,
// account and branch checks, then creates the token key once inside AWS. No parameter value is ever read or printed,
// and the token key's value is never on a command line, in the output or in the Terraform state.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { guardAction } from './guard-value.mjs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const script = read('./seo-google-secrets-infra.sh')
const workflow = read('../../.github/workflows/aws-seo-google-secrets-infra.yml')
const ci = read('../../.github/workflows/aws-infra-ci.yml')
const terraform = read('../../infra/aws/app/seo-google-secrets.tf')
const classifier = new URL('./check-seo-google-secrets-plan.py', import.meta.url).pathname

const SHA = 'a'.repeat(40)
const PREFIX = '/sea-n-shore/staging/seo-google'
const ARN = 'arn:aws:ssm:ap-south-1:310356785722:parameter/sea-n-shore/staging/seo-google'
const CLIENT_ID = 'aws_ssm_parameter.seo_google_oauth_client_id'
const CLIENT_SECRET = 'aws_ssm_parameter.seo_google_oauth_client_secret'
const PAGESPEED = 'aws_ssm_parameter.seo_google_pagespeed_api_key'
const SERVICE_ACCOUNT = 'aws_ssm_parameter.seo_google_service_account_json'
const POLICY = 'aws_iam_role_policy.ecs_execution_seo_google_parameters'
const TARGETS = [CLIENT_ID, CLIENT_SECRET, PAGESPEED, SERVICE_ACCOUNT, POLICY]
const NAMES = { [CLIENT_ID]: 'oauth-client-id', [CLIENT_SECRET]: 'oauth-client-secret', [PAGESPEED]: 'pagespeed-api-key', [SERVICE_ACCOUNT]: 'service-account-json' }
const ALL_NAMES = ['oauth-client-id', 'oauth-client-secret', 'token-key', 'pagespeed-api-key', 'service-account-json']

test('guard reads plan or apply-once, exact-head SHA, staging account, host lock, and the exact targets', () => {
  assert.ok(['plan', 'apply-once'].includes(guardAction(read('./seo-google-secrets-infra-action.txt'))))
  assert.match(script, /^EXPECTED_ACCOUNT="310356785722"$/m)
  assert.match(script, /\[\[ "\$\{SEO_GOOGLE_SECRETS_INFRA_EXPECTED_SHA:-\}" =~ \^\[0-9a-f\]\{40\}\$ \]\]/)
  assert.match(script, /\[\[ "\$\(git rev-parse HEAD\)" == "\$SEO_GOOGLE_SECRETS_INFRA_EXPECTED_SHA" \]\]/)
  assert.match(script, /\[\[ "\$\(git remote get-url origin\)" == "https:\/\/github\.com\/adityaps70\/SEA-N-SHORE-CODEX\.git" \]\]/)
  assert.match(script, /git diff --quiet HEAD -- infra\/aws\/app scripts\/aws\/seo-google-secrets-infra\.sh scripts\/aws\/check-seo-google-secrets-plan\.py "\$ACTION_FILE" "\$SITE_URL_FILE"/)
  assert.match(script, /\[\[ "\$\(aws sts get-caller-identity --query Account --output text\)" == "\$EXPECTED_ACCOUNT" \]\]/)
  const account = script.search(/get-caller-identity/)
  const lock = script.indexOf('source scripts/aws/bootstrap-terraform-lock.sh')
  assert.ok(account > 0 && lock > account && lock < script.indexOf('terraform '), 'host lock right after the account check, before Terraform')
  assert.match(script, /jq -e '\.lineage == "197a6fae-9997-636e-e52b-c3ac6da85d90"'/)
  assert.match(script, /case "\$ACTION" in plan\|apply-once\) ;;/)
  assert.deepEqual(/TARGETS=\(\n((?:  .+\n)+)\)/.exec(script)[1].trim().split(/\n\s*/), TARGETS)
  assert.match(script, /terraform_plan_bounded "\$WORK_DIR\/\$1\.log" -chdir="\$APP_DIR" plan /)
})

test('the targets and the allow-list name the resources seo-google-secrets.tf really declares', () => {
  for (const address of TARGETS) {
    const [type, name] = address.split('.')
    assert.match(terraform, new RegExp(`resource "${type}" "${name}" \\{`), address)
  }
  assert.match(terraform, /name = "\$\{local\.name_prefix\}-seo-google-parameters"\n  role = aws_iam_role\.ecs_execution\.id/)
  const checker = readFileSync(classifier, 'utf8')
  for (const address of TARGETS) assert.ok(checker.includes(`'${address}'`), address)
  assert.match(checker, /POLICY_NAME = 'sea-n-shore-staging-seo-google-parameters'\nPOLICY_ROLE = 'sea-n-shore-staging-ecs-execution'\nPOLICY_ACTIONS = \['ssm:GetParameters'\]/)
  assert.match(checker, /PLACEHOLDER = 'set-in-aws-console'/)
  assert.ok(!checker.includes('token_key'), 'the token key is not a Terraform resource')
})

test('a plan never changes AWS; apply-once applies only the classified plan after the branch and state checks', () => {
  const planOnly = script.indexOf('if [[ "$ACTION" == "plan" ]]; then')
  const moved = script.indexOf('bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1')
  const backup = script.indexOf('echo "STATE_BACKUP_VERSION=$STATE_BACKUP_VERSION"')
  const apply = script.indexOf('terraform -chdir="$APP_DIR" apply -input=false -no-color -lock-timeout=60s "$WORK_DIR/before.tfplan"')
  const put = script.indexOf('aws ssm put-parameter')
  assert.ok(script.indexOf('CLASSIFICATION="$(classify "$WORK_DIR/before.json")"') < planOnly)
  assert.match(script.slice(planOnly, moved), /echo "SEO_GOOGLE_SECRETS_INFRA_PLAN_ONLY_NO_APPLY"\n  exit 0\n/)
  assert.ok(planOnly > 0 && moved > planOnly && backup > moved && apply > backup && put > apply)
  assert.equal((script.match(/terraform -chdir="\$APP_DIR" apply/g) || []).length, 1)
  assert.equal((script.match(/aws ssm put-parameter/g) || []).length, 1)
  assert.doesNotMatch(script, /-auto-approve|terraform[^\n]* destroy|state rm|-replace=|terraform[^\n]* import/)
  for (const marker of ['SEO_GOOGLE_PLAN_VERIFIED=true', 'SEO_GOOGLE_TOKEN_KEY_CREATED=true', 'SEO_GOOGLE_PARAMETERS_VERIFIED=true', 'ECS_EXECUTION_SEO_GOOGLE_POLICY_VERIFIED=true', 'PUBLIC_SITE_LIVE_VERIFIED=true', 'SEO_GOOGLE_SECRETS_INFRA_APPLY_VERIFIED=true']) {
    assert.ok(script.includes(`echo "${marker}"`), marker)
  }
})

test('the token key is made inside AWS once: from a private file, never overwritten, never read back or printed', () => {
  // Names, types and versions only: no parameter value is read, decrypted or printed.
  assert.doesNotMatch(script, /get-parameter |get-parameters |--with-decryption|WithDecryption|get-secret-value|set -x|xtrace/)
  assert.doesNotMatch(script, /--overwrite/)
  assert.match(script, /^umask 077$/m)
  assert.match(script, /^  TOKEN_KEY_FILE="\$WORK_DIR\/token-key\.value"\n  openssl rand -base64 48 \| tr -d '\\n' > "\$TOKEN_KEY_FILE"\n/m)
  assert.match(script, /--value "file:\/\/\$TOKEN_KEY_FILE" --query Version --output text > \/dev\/null\n  rm -f -- "\$TOKEN_KEY_FILE"\n/)
  assert.match(script, /--name "\$TOKEN_KEY_NAME" --type SecureString --tier Standard/)
  assert.match(script, /\[\[ "\$\(\( \$\(wc -c < "\$TOKEN_KEY_FILE"\) \)\)" -ge 48 \]\]/)
  // The file is the only place the value lives on the host, and nothing else touches it.
  assert.equal((script.match(/\$TOKEN_KEY_FILE/g) || []).length, 4)
  assert.match(script, /if \[\[ "\$\(token_key_state\)" == missing \]\]; then\n  TOKEN_KEY_FILE=/)
})

test('the workflow is guarded: owner-merged arm, staging-apply approval, exact-head CI, account, moved branch', () => {
  assert.match(workflow, /^name: AWS SEO Google Secrets Infra$/m)
  assert.match(workflow, /group: sea-n-shore-seo-google-secrets-infra\n  cancel-in-progress: false/)
  assert.match(workflow, /GUARD_FILE: scripts\/aws\/seo-google-secrets-infra-action\.txt\n\s+shell: bash\n\s+run: bash scripts\/aws\/arm-commit-guard\.sh/)
  assert.match(workflow, /environment: staging-apply/)
  assert.match(workflow, /plan\|discover\) echo "approval=false" >> "\$GITHUB_OUTPUT" ;;/)
  assert.match(workflow, /Exact-head AWS Infrastructure CI is not green/)
  assert.match(workflow, /apply-once is allowed only from an exact branch push/)
  assert.match(workflow, /git ls-remote origin refs\/heads\/feat\/aws-native-phase-0-1/)
  assert.match(workflow, /\[\[ "\$ACCOUNT_ID" == 310356785722 \]\]/)
  assert.match(workflow, /export SEO_GOOGLE_SECRETS_INFRA_EXPECTED_SHA=\{sha\}\n\s+bash scripts\/aws\/seo-google-secrets-infra\.sh/)
  assert.match(workflow, /run: node --test scripts\/aws\/seo-google-secrets-infra-runner\.test\.mjs/)
  assert.match(workflow, /grep -q 'SEO_GOOGLE_PLAN_VERIFIED=true'/)
  assert.match(workflow, /grep -q 'SEO_GOOGLE_SECRETS_INFRA_PLAN_ONLY_NO_APPLY'/)
  assert.match(workflow, /grep -q 'SEO_GOOGLE_SECRETS_INFRA_APPLY_VERIFIED=true'/)
  const on = workflow.split('\njobs:')[0]
  for (const path of ['infra/aws/app/seo-google-secrets.tf', 'scripts/aws/check-seo-google-secrets-plan.py', 'scripts/aws/seo-google-secrets-infra.sh', 'scripts/aws/seo-google-secrets-infra-action.txt']) {
    assert.ok(on.includes(`- ${path}\n`), path)
  }
  assert.ok(!on.includes('- infra/aws/app/main.tf\n'), 'no Terraform runner triggers on main.tf')
  assert.match(ci, /run: node --test scripts\/aws\/seo-google-secrets-infra-runner\.test\.mjs/)
  assert.match(ci, /run: node --test scripts\/aws\/seo-google-secrets-infra\.test\.mjs/)
})

// ---- the classifier ----

function classify(changes) {
  const dir = mkdtempSync(join(tmpdir(), 'seo-google-plan-'))
  try {
    writeFileSync(join(dir, 'plan.json'), JSON.stringify({ resource_changes: changes }))
    return spawnSync('python3', ['-I', classifier, join(dir, 'plan.json')], { encoding: 'utf8' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const change = (address, actions, before, after, afterUnknown = {}) => ({ address, change: { actions, before, after, after_unknown: afterUnknown } })
const parameter = (address, extra = {}) => change(address, ['create'], null,
  { name: `${PREFIX}/${NAMES[address]}`, type: 'SecureString', tier: 'Standard', data_type: 'text', value: 'set-in-aws-console', ...extra },
  { arn: true, id: true, key_id: true, version: true })
const policyDoc = (action, resources) => JSON.stringify({ Version: '2012-10-17', Statement: [{ Sid: 'S', Effect: 'Allow', Action: action, Resource: resources }] })
const DOC = policyDoc(['ssm:GetParameters'], ALL_NAMES.map((name) => `${ARN}/${name}`))
const policy = (actions = ['create'], doc = null, extra = {}) => change(POLICY, actions,
  actions[0] === 'create' ? null : { name: 'sea-n-shore-staging-seo-google-parameters', role: 'sea-n-shore-staging-ecs-execution', policy: DOC },
  { name: 'sea-n-shore-staging-seo-google-parameters', role: 'sea-n-shore-staging-ecs-execution', ...(doc ? { policy: doc } : {}), ...extra },
  doc ? {} : { policy: true, id: true })
const ALL = () => [parameter(CLIENT_ID), parameter(CLIENT_SECRET), parameter(PAGESPEED), parameter(SERVICE_ACCOUNT), policy()]

test('accepts exactly the first apply (four parameters and the policy), and no change once applied', () => {
  const first = classify(ALL())
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /^SEO_GOOGLE_PLAN=CHANGES$/m)
  assert.match(first.stdout, /^SEO_GOOGLE_PLAN_CHANGES=5$/m)
  for (const address of TARGETS) assert.match(first.stdout, new RegExp(`^SEO_GOOGLE_CHANGE=${address.replace(/\./g, '\\.')}\\|create$`, 'm'))
  // Addresses only: never a value, not even the placeholder.
  assert.doesNotMatch(first.stdout + first.stderr, /set-in-aws-console/)
  // A known policy document (the parameters already exist) must be exactly right.
  assert.equal(classify([policy(['create'], DOC)]).status, 0)
  const narrower = policyDoc(['ssm:GetParameters'], ALL_NAMES.filter((name) => name !== 'token-key').map((name) => `${ARN}/${name}`))
  const fixed = policy(['update'], DOC)
  fixed.change.before.policy = narrower
  const update = classify([fixed])
  assert.equal(update.status, 0, update.stderr || 'an update of the document alone, to exactly the five')
  assert.match(classify([policy(['update'], DOC)]).stderr, /attributes other than the policy document change/, 'an update must change the document and only it')
  const done = classify(TARGETS.map((address) => ({ address, change: { actions: ['no-op'] } })))
  assert.equal(done.status, 0, done.stderr)
  assert.equal(done.stdout.trim(), 'SEO_GOOGLE_PLAN=NO_CHANGES')
})

test('refuses deletes, replacements and anything outside the allow-list', () => {
  for (const [changes, reason] of [
    [[change(CLIENT_ID, ['delete', 'create'], {}, {})], /the plan changes aws_ssm_parameter\.seo_google_oauth_client_id \['delete', 'create'\]/],
    [[change(CLIENT_SECRET, ['delete'], {}, null)], /the plan changes/],
    [[change(PAGESPEED, ['update'], {}, {})], /the plan changes/],
    [[change(SERVICE_ACCOUNT, ['create', 'delete'], {}, {})], /the plan changes/],
    [[change(POLICY, ['delete'], {}, null)], /the plan changes/],
    [[change(POLICY, ['delete', 'create'], {}, {})], /the plan changes/],
    [[change('aws_ssm_parameter.seo_google_token_key', ['create'], null, {})], /the plan changes aws_ssm_parameter\.seo_google_token_key/],
    [[change('random_password.seo_google_token_key', ['create'], null, {})], /the plan changes/],
    [[change('aws_ssm_parameter.signup_turnstile_secret', ['create'], null, {})], /the plan changes/],
    [[change('aws_ecs_task_definition.web', ['update'], {}, {})], /the plan changes aws_ecs_task_definition\.web/],
    [[change('aws_ecs_task_definition.outbox_worker', ['create'], null, {})], /the plan changes/],
    [[change('aws_iam_role.ecs_execution', ['update'], {}, {})], /the plan changes/],
    [[change('aws_iam_role_policy.ecs_execution_signup_parameters', ['update'], {}, {})], /the plan changes/],
    [[{ address: 'data.aws_caller_identity.current', change: { actions: ['read'] } }], /the plan changes/],
    [[parameter(CLIENT_ID), parameter(CLIENT_ID)], /appears twice/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0, JSON.stringify(changes))
    assert.match(result.stderr, reason)
  }
})

test('refuses a parameter that is not the declared one, or not created with the placeholder', () => {
  for (const [changes, reason] of [
    [[parameter(CLIENT_ID, { name: '/sea-n-shore/staging/other' })], /must be named/],
    [[parameter(PAGESPEED, { name: `${PREFIX}/oauth-client-id` })], /must be named/],
    [[parameter(CLIENT_SECRET, { type: 'String' })], /standard-tier SecureString/],
    [[parameter(SERVICE_ACCOUNT, { tier: 'Advanced' })], /standard-tier SecureString/],
    [[parameter(CLIENT_SECRET, { value: 'a-real-looking-secret-value' })], /placeholder value/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, reason)
    assert.doesNotMatch(result.stderr, /a-real-looking-secret-value/)
  }
  const unknownValue = parameter(CLIENT_ID)
  unknownValue.change.after_unknown.value = true
  assert.match(classify([unknownValue]).stderr, /placeholder value/)
  const keyed = parameter(CLIENT_ID, { key_id: 'arn:aws:kms:ap-south-1:310356785722:key/x' })
  keyed.change.after_unknown.key_id = false
  assert.match(classify([keyed]).stderr, /aws\/ssm key/)
})

test('refuses a policy that is wider, elsewhere, or changes more than its document', () => {
  for (const [changes, reason] of [
    [[policy(['create'], policyDoc(['ssm:GetParameters', 'ssm:GetParameter'], ALL_NAMES.map((name) => `${ARN}/${name}`)))], /must allow exactly/],
    [[policy(['create'], policyDoc(['ssm:*'], ALL_NAMES.map((name) => `${ARN}/${name}`)))], /must allow exactly/],
    [[policy(['create'], policyDoc(['ssm:GetParameters'], [`${ARN}/*`]))], /must be scoped to exactly/],
    [[policy(['create'], policyDoc(['ssm:GetParameters'], [...ALL_NAMES.map((name) => `${ARN}/${name}`), `${ARN.replace('seo-google', 'signup')}/ticket-key`]))], /must be scoped to exactly/],
    [[policy(['create'], JSON.stringify({ Statement: [{ Effect: 'Allow', Action: 'ssm:GetParameters', Resource: ALL_NAMES.map((name) => `${ARN}/${name}`), Condition: {} }] }))], /must not carry conditions/],
    [[policy(['create'], null, { role: 'sea-n-shore-staging-ecs-task' })], /must be sea-n-shore-staging-seo-google-parameters on sea-n-shore-staging-ecs-execution/],
    [[policy(['update'], DOC, { name: 'renamed' })], /must be/],
    [[policy(['update'], null)], /unknown values/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, reason)
  }
})

// ---- the runner itself, with AWS, git, openssl and Terraform stubbed ----

const STATE = {
  lineage: '197a6fae-9997-636e-e52b-c3ac6da85d90',
  serial: 41,
  resources: [
    { mode: 'managed', type: 'aws_ecs_task_definition', name: 'web', instances: [{ attributes: { container_definitions: JSON.stringify([{ name: 'web', image: 'repo:abc-1' }]) } }] },
    { mode: 'managed', type: 'aws_rds_cluster', name: 'aurora', instances: [{ attributes: { engine_version: '16.6' } }] },
  ],
}
// What the stubbed openssl prints: distinctive, so any leak into the output is caught.
const TOKEN_VALUE = 'TOKENVALUEtokenvalue0123456789+/TOKENVALUEtokenvalue0123456789AB'

function runRunner({ action = 'plan', plan = ALL(), account = '310356785722', head = SHA, branchHead = SHA, applied = false, tokenExists = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'seo-google-runner-'))
  try {
    const repo = (path) => new URL(`../../${path}`, import.meta.url).pathname
    for (const file of ['scripts/aws/seo-google-secrets-infra.sh', 'scripts/aws/check-seo-google-secrets-plan.py', 'scripts/aws/public-site-url.txt']) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      copyFileSync(repo(file), join(root, file))
    }
    // The real host lock, kept inside the fixture instead of /var/tmp.
    mkdirSync(join(root, 'var-tmp'))
    writeFileSync(join(root, 'scripts/aws/bootstrap-terraform-lock.sh'), readFileSync(repo('scripts/aws/bootstrap-terraform-lock.sh'), 'utf8').replaceAll('/var/tmp/', `${root}/var-tmp/`))
    writeFileSync(join(root, 'scripts/aws/branch-head.sh'), `printf '%s\\trefs/heads/feat/aws-native-phase-0-1\\n' ${branchHead}\n`)
    writeFileSync(join(root, 'scripts/aws/seo-google-secrets-infra-action.txt'), action === 'plan' ? 'plan\n' : `apply-once ${SHA}\n`)
    mkdirSync(join(root, 'infra/aws/app'), { recursive: true })
    writeFileSync(join(root, 'state.json'), JSON.stringify(STATE))
    writeFileSync(join(root, 'before.json'), JSON.stringify({ resource_changes: plan }))
    writeFileSync(join(root, 'after.json'), JSON.stringify({ resource_changes: TARGETS.map((address) => ({ address, change: { actions: ['no-op'] } })) }))
    if (applied) writeFileSync(join(root, 'applied'), '')
    if (tokenExists) writeFileSync(join(root, 'token-created'), '')
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const stub = (name, body) => { writeFileSync(join(bin, name), `#!/bin/bash\necho "${name} $*" >> "${root}/calls"\n${body}\n`); chmodSync(join(bin, name), 0o755) }
    stub('git', `case "$1 $2" in "rev-parse HEAD") echo ${head} ;; "remote get-url") echo https://github.com/adityaps70/SEA-N-SHORE-CODEX.git ;; "diff --quiet") exit 0 ;; *) exit 1 ;; esac`)
    stub('openssl', `[[ "$*" == "rand -base64 48" ]] || exit 1; printf '%s\\n' '${TOKEN_VALUE}'`)
    stub('terraform', `for a in "$@"; do case "$a" in
  init) exit 0 ;;
  plan) for o in "$@"; do [[ "$o" == -out=* ]] && : > "\${o#-out=}"; done; exit 0 ;;
  show) if [[ -e "${root}/applied" ]]; then cat "${root}/after.json"; else cat "${root}/before.json"; fi; exit 0 ;;
  apply) : > "${root}/applied"; exit 0 ;;
esac; done; exit 1`)
    const doc = `{"Statement":[{"Effect":"Allow","Action":["ssm:GetParameters"],"Resource":[${ALL_NAMES.map((name) => `"${ARN}/${name}"`).join(',')}]}]}`
    stub('aws', `case "$1 $2" in
  "sts get-caller-identity") echo ${account} ;;
  "s3api get-object") cp "${root}/state.json" "\${@: -1}"; echo '{"VersionId":"state-v1"}' ;;
  "s3api get-bucket-versioning") echo Enabled ;;
  "ssm describe-parameters")
    [[ -e "${root}/applied" ]] && printf '%s\\tSecureString\\tStandard\\t1\\n' ${['oauth-client-id', 'oauth-client-secret', 'pagespeed-api-key', 'service-account-json'].map((name) => `${PREFIX}/${name}`).join(' ')}
    [[ -e "${root}/token-created" ]] && printf '%s\\tSecureString\\tStandard\\t1\\n' ${PREFIX}/token-key
    exit 0 ;;
  "ssm put-parameter")
    [[ ! -e "${root}/token-created" ]] || { echo "ParameterAlreadyExists" >&2; exit 254; }
    for a in "$@"; do [[ "$a" == file://* ]] && cp "\${a#file://}" "${root}/token-seen"; done
    : > "${root}/token-created"; echo 1 ;;
  "iam get-role-policy") [[ -e "${root}/applied" ]] || exit 254; echo '${doc}' ;;
  *) exit 1 ;;
esac`)
    stub('curl', 'echo 200')
    const result = spawnSync('bash', ['scripts/aws/seo-google-secrets-infra.sh'], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: root, TMPDIR: join(root, 'var-tmp'), SEO_GOOGLE_SECRETS_INFRA_EXPECTED_SHA: SHA },
    })
    const calls = existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8') : ''
    const tokenSeen = existsSync(join(root, 'token-seen')) ? readFileSync(join(root, 'token-seen'), 'utf8') : null
    const leftovers = spawnSync('find', [root, '-name', 'token-key.value'], { encoding: 'utf8' }).stdout.trim()
    return { ...result, calls, tokenSeen, leftovers, applied: existsSync(join(root, 'applied')), tokenCreated: existsSync(join(root, 'token-created')) }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('plan mode prints addresses and counts, the evidence lines, and changes nothing (no apply, no token key)', () => {
  const run = runRunner()
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.applied, false)
  assert.equal(run.tokenCreated, false)
  assert.doesNotMatch(run.calls, /^terraform .* apply /m)
  assert.doesNotMatch(run.calls, /put-parameter|^openssl /m)
  assert.match(run.calls, /^terraform -chdir=\S+ plan -input=false -no-color -lock-timeout=60s (-target=\S+ ){5}-var-file=/m)
  for (const address of TARGETS) assert.match(run.calls, new RegExp(`-target=${address.replace(/\./g, '\\.')} `))
  for (const line of ['SEO_GOOGLE_PLAN=CHANGES', 'SEO_GOOGLE_PLAN_CHANGES=5', 'SEO_GOOGLE_PLAN_VERIFIED=true', 'SEO_GOOGLE_SECRETS_INFRA_ACTION=plan', 'STATE_SERIAL_BEFORE=41', 'SEO_GOOGLE_TOKEN_KEY_BEFORE=missing', 'SEO_GOOGLE_SECRETS_INFRA_PLAN_ONLY_NO_APPLY']) {
    assert.match(run.stdout, new RegExp(`^${line}$`, 'm'), line)
  }
  assert.match(run.stdout, /^SEO_GOOGLE_LIVE_BEFORE parameters=\[\] execution_policy="missing"$/m)
  assert.match(run.stdout, /^PLAN_SHA256=[0-9a-f]{64}$/m)
  assert.doesNotMatch(run.stdout, /set-in-aws-console|STATE_BACKUP_VERSION|APPLY_VERIFIED/)
  assert.doesNotMatch(run.calls, /branch-head|get-bucket-versioning|get-parameter |decryption/)
})

test('refuses before any change: a refused plan, a different commit, another account, or a moved branch', () => {
  const refused = runRunner({ action: 'apply-once', plan: [...ALL(), change('aws_ecs_task_definition.web', ['update'], {}, {})] })
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /Refusing: the plan changes/)
  assert.equal(refused.applied, false)
  assert.equal(refused.tokenCreated, false)

  const otherHead = runRunner({ head: 'b'.repeat(40) })
  assert.notEqual(otherHead.status, 0)
  assert.doesNotMatch(otherHead.calls, /^(aws|terraform) /m)

  const otherAccount = runRunner({ account: '111111111111' })
  assert.notEqual(otherAccount.status, 0)
  assert.doesNotMatch(otherAccount.calls, /^terraform /m)

  const moved = runRunner({ action: 'apply-once', branchHead: 'c'.repeat(40) })
  assert.notEqual(moved.status, 0)
  assert.match(moved.stderr, /Branch moved after the SEO Google secrets run started/)
  assert.equal(moved.applied, false)
  assert.equal(moved.tokenCreated, false)
})

test('apply-once applies the classified plan, creates the token key once and verifies the live resources, never printing it', () => {
  const run = runRunner({ action: 'apply-once' })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.applied, true)
  assert.equal(run.tokenCreated, true)
  assert.equal((run.calls.match(/^terraform .* apply /gm) || []).length, 1)
  assert.match(run.calls, /^terraform -chdir=\S+ apply -input=false -no-color -lock-timeout=60s \S+\/before\.tfplan$/m)
  for (const line of ['STATE_BACKUP_VERSION=state-v1', 'SEO_GOOGLE_TOKEN_KEY_CREATED=true', 'SEO_GOOGLE_PARAMETERS_VERIFIED=true', 'ECS_EXECUTION_SEO_GOOGLE_POLICY_VERIFIED=true', 'PUBLIC_SITE_LIVE_VERIFIED=true', 'SEO_GOOGLE_SECRETS_INFRA_APPLY_VERIFIED=true']) {
    assert.match(run.stdout, new RegExp(`^${line}$`, 'm'), line)
  }
  assert.match(run.stdout, /^SEO_GOOGLE_LIVE_AFTER parameters=\[(\/sea-n-shore\/staging\/seo-google\/[a-z-]+:SecureString:Standard:v1 ?){5}\] execution_policy=\["ssm:GetParameters"\]$/m)

  // AWS got the random value (64 characters, no newline) from a file; it is nowhere in the output, the command lines
  // or the error stream, and the file is gone.
  assert.equal(run.tokenSeen, TOKEN_VALUE)
  assert.ok(run.tokenSeen.length >= 48)
  for (const [where, text] of [['stdout', run.stdout], ['stderr', run.stderr], ['command lines', run.calls]]) {
    assert.ok(!text.includes(TOKEN_VALUE), `the token key leaked into ${where}`)
    assert.ok(!text.includes(TOKEN_VALUE.slice(0, 16)), `part of the token key leaked into ${where}`)
  }
  assert.equal((run.calls.match(/^aws ssm put-parameter /gm) || []).length, 1)
  assert.match(run.calls, /^aws ssm put-parameter --region ap-south-1 --name \/sea-n-shore\/staging\/seo-google\/token-key --type SecureString --tier Standard .* --value file:\/\/\S+\/token-key\.value --query Version --output text$/m)
  assert.doesNotMatch(run.calls, /--overwrite|get-parameter |--with-decryption/)
  assert.equal(run.leftovers, '', 'the value file is removed')
})

test('an existing token key is never replaced: apply-once only finishes the rest, and a re-run changes nothing', () => {
  const rest = runRunner({ action: 'apply-once', tokenExists: true })
  assert.equal(rest.status, 0, rest.stderr)
  assert.equal(rest.applied, true)
  assert.match(rest.stdout, /^SEO_GOOGLE_TOKEN_KEY_BEFORE=present$/m)
  assert.match(rest.stdout, /^SEO_GOOGLE_TOKEN_KEY_CREATED=false$/m)
  assert.doesNotMatch(rest.calls, /put-parameter|^openssl /m)
  assert.equal(rest.tokenSeen, null)

  // Terraform already applied but the token key missing (an earlier run stopped in between): only the token key.
  const tokenOnly = runRunner({ action: 'apply-once', applied: true })
  assert.equal(tokenOnly.status, 0, tokenOnly.stderr)
  assert.doesNotMatch(tokenOnly.calls, /^terraform .* apply /m)
  assert.doesNotMatch(tokenOnly.stdout, /STATE_BACKUP_VERSION/)
  assert.match(tokenOnly.stdout, /^SEO_GOOGLE_PLAN=NO_CHANGES$/m)
  assert.match(tokenOnly.stdout, /^SEO_GOOGLE_TOKEN_KEY_CREATED=true$/m)
  assert.match(tokenOnly.stdout, /^SEO_GOOGLE_SECRETS_INFRA_APPLY_VERIFIED=true$/m)
  assert.ok(!(tokenOnly.stdout + tokenOnly.stderr + tokenOnly.calls).includes(TOKEN_VALUE))
  // ...but a plan run in that state still changes nothing.
  const planOnly = runRunner({ applied: true })
  assert.equal(planOnly.status, 0, planOnly.stderr)
  assert.match(planOnly.stdout, /^SEO_GOOGLE_SECRETS_INFRA_PLAN_ONLY_NO_APPLY$/m)
  assert.doesNotMatch(planOnly.calls, /put-parameter|^openssl /m)

  for (const action of ['plan', 'apply-once']) {
    const done = runRunner({ action, applied: true, tokenExists: true })
    assert.equal(done.status, 0, done.stderr)
    assert.match(done.stdout, /^SEO_GOOGLE_SECRETS_ALREADY_APPLIED=true$/m)
    assert.doesNotMatch(done.calls, /put-parameter|^openssl |^terraform .* apply /m)
  }
})
