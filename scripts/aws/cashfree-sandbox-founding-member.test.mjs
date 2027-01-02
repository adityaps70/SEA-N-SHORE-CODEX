// Founding Member sandbox E2E contract: nothing live is touched, only Cashfree TEST keys against Cashfree's sandbox, the
// app under test is an exact reviewed commit, and the plan's switch is on only in the runner's throwaway database.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const workflow = read('../../.github/workflows/cashfree-sandbox-founding-member.yml')
const spec = read('../e2e/cashfree-sandbox-founding-member/founding-member.spec.ts')
const config = read('../e2e/cashfree-sandbox-founding-member/playwright.config.ts')
const seed = read('../e2e/cashfree-sandbox-founding-member/seed.ts')

test('no AWS access at all, and the token can only read the repository', () => {
  assert.match(workflow, /\npermissions:\n  contents: read\n\n/)
  assert.doesNotMatch(workflow, /id-token|configure-aws-credentials|AWS_ROLE_TO_ASSUME|aws (sts|ssm|cognito|s3|secretsmanager|rds)/)
  assert.doesNotMatch(workflow, /-action\.txt|arm-commit-guard/, 'no guard file: this workflow never reaches AWS')
  assert.match(workflow, /AURORA_HOST: 127\.0\.0\.1\n/)
  assert.doesNotMatch(workflow, /AURORA_SECRET_ARN|seanshore\.in/)
  assert.doesNotMatch(spec + seed, /seanshore\.in|amazonaws\.com/)
})

test('the jobs run only from feat/aws-native-phase-0-1, and the sandbox job only on a manual start', () => {
  const guards = workflow.match(/^    if: .*$/gm) ?? []
  assert.deepEqual(guards, [
    "    if: github.ref == 'refs/heads/feat/aws-native-phase-0-1'",
    "    if: github.ref == 'refs/heads/feat/aws-native-phase-0-1' && github.event_name == 'workflow_dispatch'",
  ])
  assert.doesNotMatch(workflow, /startsWith\(github\.ref|contains\(github\.ref|github\.ref != /)
  assert.match(workflow, /\non:\n  push:\n    branches:\n      - feat\/aws-native-phase-0-1\n    paths:/)
  assert.match(workflow, /  sandbox-e2e:\n    needs: contract\n/)
})

test('the app under test is the exact head of a named Founding Member branch', () => {
  assert.match(workflow, /app_branch:\n        description: [^\n]+\n        type: choice\n        options:\n          - claude\/founding-member-cards\n          - feat\/aws-native-phase-0-1\n/)
  assert.match(workflow, /\[\[ "\$APP_SHA" =~ \^\[0-9a-f\]\{40\}\$ \]\]/)
  assert.match(workflow, /HEAD_SHA="\$\(git -C harness ls-remote origin "refs\/heads\/\$APP_BRANCH" \| cut -f1\)"\n\s+\[\[ "\$HEAD_SHA" == "\$APP_SHA" \]\] \|\|/)
  assert.match(workflow, /ref: \$\{\{ inputs\.app_sha \}\}\n\s+path: app\n/)
  assert.match(workflow, /\[\[ "\$\(git -C app rev-parse HEAD\)" == "\$APP_SHA" \]\]/)
  assert.match(workflow, /0118_lifetime_plan\.sql \]\] \|\| \{ echo "The app under test has no migration 0118/)
  // The test files come from feat, never from the branch under test.
  assert.match(workflow, /cp -R harness\/scripts\/e2e\/cashfree-sandbox-founding-member app\/scripts\/e2e\//)
  assert.match(workflow, /cp harness\/scripts\/e2e\/cashfree-sandbox\/fake-cognito\.mjs \/tmp\/fake-cognito\/fake-cognito\.mjs/)
})

test('only the TEST secrets, only in the key check and the test step, only with purchase=true', () => {
  const uses = workflow.match(/secrets\.[A-Z_]+/g) ?? []
  assert.deepEqual([...new Set(uses)].sort(), ['secrets.CASHFREE_TEST_CLIENT_ID', 'secrets.CASHFREE_TEST_CLIENT_SECRET'])
  assert.equal(uses.length, 4)
  assert.match(workflow, /CASHFREE_CLIENT_ID: \$\{\{ inputs\.purchase && secrets\.CASHFREE_TEST_CLIENT_ID \|\| '' \}\}/)
  assert.match(workflow, /CASHFREE_CLIENT_SECRET: \$\{\{ inputs\.purchase && secrets\.CASHFREE_TEST_CLIENT_SECRET \|\| '' \}\}/)
  assert.match(workflow, /- name: Check the keys against Cashfree sandbox \(read-only\)\n        if: env\.RUN_PURCHASE == 'true'\n/)
  assert.match(workflow, /\n  CASHFREE_ENVIRONMENT: sandbox\n/)
  assert.match(spec, /test\.skip\(process\.env\.RUN_PURCHASE !== 'true'/)
})

test('the keys must be accepted by Cashfree sandbox, checked read-only, before anything runs', () => {
  const step = workflow.slice(workflow.indexOf('- name: Check the keys against Cashfree sandbox (read-only)'), workflow.indexOf('- name: Start the Cognito stand-in'))
  assert.ok(step.length > 100)
  assert.ok(workflow.indexOf('- name: Make Cashfree production unreachable') < workflow.indexOf('- name: Check the keys against Cashfree sandbox'))
  assert.equal((step.match(/curl /g) ?? []).length, 1)
  assert.doesNotMatch(step, /-X |--request|-d |--data/)
  assert.match(step, /"https:\/\/sandbox\.cashfree\.com\/pg\/orders\/sns_credential_check_\$\{GITHUB_RUN_ID\}_does_not_exist"/)
  assert.match(step, /404\) echo "CASHFREE_SANDBOX_KEYS_ACCEPTED=true" ;;/)
  assert.match(step, /401\|403\) echo "Cashfree sandbox refused these keys \(HTTP \$STATUS\)[^"]*" >&2; exit 1 ;;/)
  assert.match(step, /\*\) echo "Unexpected answer from Cashfree sandbox \(HTTP \$STATUS\); stopping\." >&2; exit 1 ;;/)
  assert.match(step, /umask 077/)
  assert.match(step, /-H @"\$HEADERS"/)
  assert.doesNotMatch(step, /echo[^\n]*\$CASHFREE_TEST_CLIENT_(ID|SECRET)/)
})

test('Cashfree production is unreachable from the runner and the browser; the test talks to the sandbox only', () => {
  assert.match(workflow, /for host in api\.cashfree\.com payments\.cashfree\.com payout-api\.cashfree\.com; do echo "192\.0\.2\.1 \$host"/)
  assert.match(workflow, /! curl -s --max-time 5 -o \/dev\/null https:\/\/api\.cashfree\.com\/ \|\|/)
  assert.match(config, /--host-resolver-rules=MAP api\.cashfree\.com ~NOTFOUND, MAP payments\.cashfree\.com ~NOTFOUND, MAP payout-api\.cashfree\.com ~NOTFOUND/)
  assert.match(config, /retries: 0/)
  assert.match(config, /deviceScaleFactor: 2/)
  // Every Cashfree URL the test itself calls is the sandbox.
  const hosts = [...spec.matchAll(/https:\/\/([a-z0-9.-]+)/g)].map((m) => m[1])
  assert.deepEqual([...new Set(hosts)], ['sandbox.cashfree.com'])
  assert.doesNotMatch(spec, /api\.cashfree\.com/)
  assert.match(spec, /const CASHFREE_SANDBOX = 'https:\/\/sandbox\.cashfree\.com\/pg'/)
  assert.match(spec, /expect\(process\.env\.CASHFREE_ENVIRONMENT\)\.toBe\('sandbox'\)/)
  // The refund read is a GET of one order's refunds; the only write the test makes is to the local app.
  assert.doesNotMatch(spec, /method: 'POST'[^\n]*cashfree/i)
  assert.match(spec, /page\.request\.post\('\/api\/payments\/cashfree\/webhook'/)
})

test('the switch is on only in the runner database; fixture data only', () => {
  assert.match(seed, /if \(!\['127\.0\.0\.1', 'localhost'\]\.includes\(host\)\) throw/)
  assert.match(seed, /export const SANDBOX_FOUNDING_SETTING = \{ enabled: true, seatLimit: 10, endsAt: '2027-03-31T18:29:00\.000Z' \}/)
  assert.match(seed, /insert into public\.site_settings \(key, value\) values \('founding_member_plan', \$1::jsonb\)/)
  assert.match(seed, /if \(!email\.endsWith\('@example\.com'\)\)/)
  assert.match(workflow, /image: postgres:16\n/)
  assert.match(workflow, /E2E_MEMBER_EMAIL: sandbox-founder@example\.com\n/)
  assert.match(workflow, /E2E_MEMBER_NAME: Sandbox Founder\n/)
  for (const text of [workflow, spec, seed]) {
    for (const email of text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/g) ?? []) assert.match(email, /@example\.com$|^testsuccess@gocash$/, `fixture address only: ${email}`)
  }
})

test('the purchase checks every outcome the owner asked for, with a screenshot at each step', () => {
  for (const check of [
    /const PRICE_MINOR = 5_000_000/, /const SAC = '998439'/, /const GST_BASIS_POINTS = 1800/, /const SEAT_LIMIT = 10/,
    /const TERMS_VERSION = '2027-01-v1'/, /const AVAILABLE_UNTIL = 'Available until 31 March 2027'/,
    /status: 'active', billing_provider: 'lifetime', current_period_ends_at: null/,
    /getByLabel\('Founding Member'\)\.first\(\)\)\.toBeVisible\(\)/,
    /expect\(invoice!\.sac\)\.toBe\(SAC\)/,
    /\$\{SEAT_LIMIT - 1\} of \$\{SEAT_LIMIT\} places left/,
    /Yes, refund in full/,
    /expect\(current\)\.toMatchObject\(\{ status: 'refunded' \}\)/,
    /expect\(page\.getByLabel\('Founding Member'\)\)\.toHaveCount\(0\)/,
    /from public\.tax_credit_notes where invoice_id = \$1/,
    /'pricing-after-refund'/,
  ]) assert.match(spec, check)
  const shots = spec.match(/await shot\(/g) ?? []
  assert.ok(shots.length >= 14, `screenshots: ${shots.length}`)
  assert.match(workflow, /name: founding-member-sandbox-shots\n/)
  assert.match(workflow, /\/tmp\/fm-sandbox-shots\n/)
})
