// Cashfree sandbox subscriptions schedule test (owner-approved 31 Dec: sandbox only, no AWS, no deploy, no live keys).
// Contract: only Cashfree's sandbox base URL, production hosts blocked, no AWS credentials or permissions, and only the
// CASHFREE_TEST_* secrets.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const workflow = read('../../.github/workflows/cashfree-sandbox-subscriptions.yml')
const runner = read('../e2e/cashfree-sandbox-subscriptions/run.mjs')
const libSource = read('../e2e/cashfree-sandbox-subscriptions/lib.mjs')
const lib = await import('../e2e/cashfree-sandbox-subscriptions/lib.mjs')

test('only the sandbox base URL is ever built', () => {
  assert.equal(lib.SANDBOX_BASE, 'https://sandbox.cashfree.com/pg')
  assert.equal(lib.sandboxUrl('/subscriptions/sbxfcd-1-card-t1'), 'https://sandbox.cashfree.com/pg/subscriptions/sbxfcd-1-card-t1')
  assert.equal(lib.sandboxUrl('/simulate'), 'https://sandbox.cashfree.com/pg/simulate')
  // A hostile path is refused or stays under the sandbox base.
  for (const path of ['//api.cashfree.com/pg/plans', '@api.cashfree.com/pg', 'https://api.cashfree.com/pg/plans', '/../../x', '/..%2F..%2Fx', '']) {
    let url = null
    try { url = lib.sandboxUrl(path) } catch { url = null }
    if (url !== null) assert.ok(url.startsWith('https://sandbox.cashfree.com/pg/'), path)
  }
  assert.throws(() => lib.sandboxUrl('https://api.cashfree.com/pg/plans'))
  assert.throws(() => lib.sandboxUrl('/../../x'))
  // No production base URL or host anywhere in the runner, other than the list of hosts it blocks.
  for (const source of [runner, libSource]) {
    assert.doesNotMatch(source, /https:\/\/api\.cashfree\.com|https:\/\/payments\.cashfree\.com|CASHFREE_PG_BASE_URLS|production:/)
    assert.doesNotMatch(source, /from '(@\/|[^']*src\/)|import\('(@\/|[^']*src\/)/, 'the runner does not load the app (no production switch to flip)')
  }
  // Every Cashfree call goes through sandboxUrl, and fetch is called in exactly one place.
  assert.equal((runner.match(/\bfetch\(/g) ?? []).length, 1)
  assert.match(runner, /response = await fetch\(sandboxUrl\(path\), \{/)
  assert.match(runner, /if \(process\.env\.CASHFREE_ENVIRONMENT !== 'sandbox'\) fail\(/)
  assert.match(runner, /Cashfree\(\{ mode: 'sandbox' \}\)\.subscriptionsCheckout/)
  assert.doesNotMatch(runner, /mode: 'production'/)
})

test('Cashfree production is unreachable from the runner and from its browser', () => {
  assert.deepEqual(lib.PRODUCTION_HOSTS, ['api.cashfree.com', 'payments.cashfree.com', 'payout-api.cashfree.com'])
  assert.match(workflow, /for host in api\.cashfree\.com payments\.cashfree\.com payout-api\.cashfree\.com; do echo "192\.0\.2\.1 \$host"/)
  assert.match(workflow, /! curl -s --max-time 5 -o \/dev\/null https:\/\/api\.cashfree\.com\/ \|\|/)
  assert.match(runner, /--host-resolver-rules=\$\{PRODUCTION_HOSTS\.map\(\(h\) => `MAP \$\{h\} ~NOTFOUND`\)\.join\(', '\)\}/)
  // Blocked before the keys are checked or used.
  const block = workflow.indexOf('- name: Make Cashfree production unreachable')
  assert.ok(block > 0 && block < workflow.indexOf('- name: Check the keys against Cashfree sandbox (read-only)'))
  assert.ok(block < workflow.indexOf('- name: Run the sandbox subscriptions test'))
})

test('no AWS credentials or permissions: the token can only read the repository', () => {
  assert.match(workflow, /\npermissions:\n  contents: read\n\n/)
  assert.doesNotMatch(workflow, /id-token|configure-aws-credentials|AWS_ROLE_TO_ASSUME|aws-actions|AWS_ACCESS_KEY|AWS_SECRET|aws (sts|ssm|s3|rds|secretsmanager)|amazonaws/)
  assert.doesNotMatch(workflow, /^\s+permissions:\n(?!\s+contents: read)/m)
  assert.doesNotMatch(runner + libSource, /AWS_|aws-sdk|@aws-sdk|AURORA_|seanshore\.in/)
  // No database and no app build or deploy.
  const code = workflow.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n')
  assert.doesNotMatch(code, /services:|postgres|npm run build|deploy|-action\.txt/)
})

test('only the CASHFREE_TEST_* secrets, and only in the key check and the test step', () => {
  const uses = workflow.match(/secrets\.[A-Z_]+/g) ?? []
  assert.deepEqual([...new Set(uses)].sort(), ['secrets.CASHFREE_TEST_CLIENT_ID', 'secrets.CASHFREE_TEST_CLIENT_SECRET'])
  assert.equal(uses.length, 4)
  assert.match(workflow, /\nenv:\n  CASHFREE_ENVIRONMENT: sandbox\n/)
  assert.doesNotMatch(workflow, /secrets: inherit|toJSON\(secrets\)/)
  // The runner reads only the TEST keys.
  assert.deepEqual([...new Set(runner.match(/process\.env\.[A-Z_]+/g))].sort(), [
    'process.env.CASHFREE_ENVIRONMENT', 'process.env.CASHFREE_TEST_CLIENT_ID', 'process.env.CASHFREE_TEST_CLIENT_SECRET', 'process.env.GITHUB_RUN_ID',
    'process.env.GITHUB_STEP_SUMMARY', 'process.env.IDS', 'process.env.METHODS', 'process.env.MODE', 'process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE', 'process.env.TESTS',
  ])
  // Keys never reach the log.
  assert.doesNotMatch(runner, /console\.(log|error|warn)\([^\n]*client(Id|Secret)/)
  assert.doesNotMatch(workflow, /echo[^\n]*\$CASHFREE_TEST_CLIENT_(ID|SECRET)/)
})

test('the keys must be accepted by Cashfree sandbox, checked read-only, before anything runs', () => {
  const step = workflow.slice(workflow.indexOf('- name: Check the keys against Cashfree sandbox (read-only)'), workflow.indexOf('- name: Install Playwright and Chromium'))
  assert.ok(step.length > 100)
  assert.equal((step.match(/curl /g) ?? []).length, 1)
  assert.doesNotMatch(step, /-X |--request|-d |--data/)
  assert.match(step, /"https:\/\/sandbox\.cashfree\.com\/pg\/orders\/sns_credential_check_\$\{GITHUB_RUN_ID\}_does_not_exist"/)
  assert.match(step, /404\) echo "CASHFREE_SANDBOX_KEYS_ACCEPTED=true" ;;/)
  assert.match(step, /umask 077/)
  assert.match(step, /-H @"\$HEADERS"/)
})

test('Cashfree is used only on a manual start, from feat/aws-native-phase-0-1 only; inputs reach the runner as env', () => {
  // A push to feat (these files only) runs the contract test alone, with no keys; it also registers the workflow.
  assert.match(workflow, /\non:\n  push:\n    branches:\n      - feat\/aws-native-phase-0-1\n    paths:\n      - \.github\/workflows\/cashfree-sandbox-subscriptions\.yml\n      - scripts\/e2e\/cashfree-sandbox-subscriptions\/\*\*\n      - scripts\/aws\/cashfree-sandbox-subscriptions\.test\.mjs\n  workflow_dispatch:\n/)
  assert.doesNotMatch(workflow, /^  (pull_request|pull_request_target|schedule|workflow_run|repository_dispatch):/m)
  const steps = workflow.slice(workflow.indexOf('\n    steps:\n')).split(/\n(?=      - name: )/).slice(1)
  const keyless = ['Checkout exact branch head', 'Use Node 22', 'Verify the sandbox subscriptions contract']
  for (const step of steps) {
    const name = /- name: (.+)/.exec(step)[1]
    if (keyless.includes(name)) { assert.doesNotMatch(step, /secrets\.|\n        if:/, name); continue }
    assert.match(step, /\n        if: (always\(\) && )?github\.event_name == 'workflow_dispatch'( && \(inputs\.mode == 'create' \|\| inputs\.mode == 'approve'\))?\n/, `${name} runs on a manual start only`)
  }
  assert.equal(steps.length, keyless.length + 5)
  const guards = workflow.match(/^    if: .*github\.ref.*$/gm) ?? []
  assert.deepEqual(guards, ["    if: github.ref == 'refs/heads/feat/aws-native-phase-0-1'"])
  assert.match(workflow, /^    timeout-minutes: \d+$/m)
  // ${{ inputs.* }} only as env values or if: conditions, never inside a run: script.
  for (const line of workflow.split('\n').filter((l) => l.includes('inputs.'))) {
    assert.match(line, /^\s+(MODE|IDS|METHODS|TESTS): \$\{\{ inputs\.[a-z]+ \}\}$|^\s+if: github\.event_name == 'workflow_dispatch' && \(inputs\.mode == /, line)
  }
})

test('only our own sandbox ids are read, approved or simulated', () => {
  assert.deepEqual(lib.parseIds('sbxfcd-123-card-t1, sbxfcd-123-enach-t4'), ['sbxfcd-123-card-t1', 'sbxfcd-123-enach-t4'])
  assert.equal(lib.parseIds('run:42').length, 12)
  assert.deepEqual(lib.parseIds('run:42', { methods: ['upi'], tests: ['2'] }), ['sbxfcd-42-upi-t2'])
  for (const bad of ['sub_123', 'sbxfcd-1-card-t5', 'sbxfcd-1-netbanking-t1', '../plans', 'sbxfcd-1-card-t1/manage'])
    assert.throws(() => lib.parseIds(bad), bad)
  assert.match(runner, /const ids = parseIds\(process\.env\.IDS, \{ methods, tests \}\)/)
  // The runner never cancels or changes a mandate, and never raises a charge itself.
  assert.doesNotMatch(runner, /\/manage|subscriptions\/pay|'CANCEL'|PAUSE|ACTIVATE/)
})

test('fake customer details and Cashfree\'s documented sandbox test methods only', () => {
  assert.deepEqual(lib.CUSTOMER, { customer_name: 'Sandbox Tester', customer_email: 'sandbox-subscriber@example.com', customer_phone: '9999999999' })
  assert.equal(lib.SANDBOX_UPI, 'testsuccess@gocash')
  assert.equal(lib.SANDBOX_OTP, '111000')
  assert.equal(lib.SANDBOX_CARD.number, '4706131211212123')
  assert.deepEqual([lib.SANDBOX_BANK.accountNumber, lib.SANDBOX_BANK.ifsc], ['1111222233', 'TEST0001234'])
})

test('the four tests send what they say, one payment method per subscription', () => {
  const now = new Date('2026-12-31T08:30:00Z') // 14:00 IST
  const late = new Date('2026-12-31T16:00:00Z') // 21:30 IST
  const body = (test, method, firstChargeAt) => lib.createBody({ id: lib.subscriptionId('1', method, test), method, test, firstChargeAt, returnUrl: 'http://127.0.0.1:8787/return' })
  // 1: exactly today's plain purchase: no first charge date, no authorization amount.
  const t1 = body(1, 'card', lib.firstChargeFor(1, 'card', now))
  assert.equal(t1.subscription_first_charge_time, undefined)
  assert.deepEqual(t1.authorization_details, { payment_methods: ['card'] })
  // 2: card/UPI T+1 (T+2 from 9 PM IST), eNACH T+4, with the ₹1 refundable authorization.
  assert.equal(lib.cashfreeTime(lib.firstChargeFor(2, 'upi', now)), '2027-01-01T08:30:00Z')
  assert.equal(lib.cashfreeTime(lib.firstChargeFor(2, 'card', late)), '2027-01-02T16:00:00Z')
  assert.equal(lib.cashfreeTime(lib.firstChargeFor(2, 'enach', now)), '2027-01-04T08:30:00Z')
  const t2 = body(2, 'enach', lib.firstChargeFor(2, 'enach', now))
  assert.deepEqual(t2.authorization_details, { payment_methods: ['enach'], authorization_amount: 1, authorization_amount_refund: true })
  assert.equal(t2.subscription_first_charge_time, '2027-01-04T08:30:00Z')
  // 3: one month away.
  assert.equal(lib.cashfreeTime(lib.firstChargeFor(3, 'upi', now)), '2027-01-31T08:30:00Z')
  // 4: nearest first, starting an hour away.
  assert.equal(lib.LATE_APPROVAL_OFFSETS_MIN[0], 60)
  // …and 00:05 IST the next day, the date Cashfree's sandbox named as the earliest (31 Dec), in time order.
  assert.deepEqual(lib.lateApprovalCandidates(now).map(lib.cashfreeTime),
    ['2026-12-31T09:30:00Z', '2026-12-31T11:30:00Z', '2026-12-31T14:30:00Z', '2026-12-31T18:35:00Z', '2026-12-31T20:30:00Z', '2027-01-01T09:30:00Z'])
  // Each attempt has its own idempotency key (one key with another body is a 422).
  const runner = read('../e2e/cashfree-sandbox-subscriptions/run.mjs')
  assert.match(runner, /const key = `\$\{id\}-a\$\{attempt\}`/)
  assert.doesNotMatch(runner, /inlinePlan \}\), id\)/)
  assert.throws(() => lib.firstChargeFor(4, 'card', now))
  // The plan is yearly PERIODIC, as a yearly plan price.
  assert.deepEqual([lib.PLAN_BODY.plan_type, lib.PLAN_BODY.plan_intervals, lib.PLAN_BODY.plan_interval_type], ['PERIODIC', 1, 'YEAR'])
  // 31 Dec: when POST /plans is refused with "Profile is inactive", the same yearly plan is sent inline.
  assert.deepEqual(body(1, 'upi', null).plan_details, { plan_id: 'sbx-fcd-yearly-100' })
  const inline = lib.createBody({ id: lib.subscriptionId('1', 'upi', 1), method: 'upi', test: 1, firstChargeAt: null, returnUrl: 'x', inlinePlan: true }).plan_details
  assert.deepEqual([inline.plan_type, inline.plan_amount, inline.plan_intervals, inline.plan_interval_type], ['PERIODIC', 100, 1, 'YEAR'])
  assert.ok(lib.isProfileInactive({ code: 'profile_inactive', message: 'Profile is inactive.' }))
  assert.ok(!lib.isProfileInactive({ code: 'subscription_id_already_exists', message: 'x' }))
})

test('the log keeps schedule fields only: no customer details or session ids', () => {
  const picked = lib.pickSubscription({
    subscription_status: 'ACTIVE', next_schedule_date: '2027-01-01T00:00:00+05:30', subscription_first_charge_time: '',
    subscription_session_id: 'subs_token_secret', customer_details: { customer_email: 'x@example.com', customer_phone: '9999999999' },
    authorization_details: { authorization_amount: 1, authorization_amount_refund: true, authorization_status: 'ACTIVE', payment_group: 'upi' },
  })
  assert.doesNotMatch(JSON.stringify(picked), /subs_token|example\.com|9999999999/)
  assert.deepEqual(picked.authorization, { amount: '1', refund: true, status: 'ACTIVE', time: null, method: 'upi' })
  const table = lib.summaryTable([{ id: 'sbxfcd-1-upi-t1', method: 'upi', test: 1, accepted: true, subscription: picked, payments: [] }])
  assert.match(table, /\| upi \| t1 \| sbxfcd-1-upi-t1 \| none \| yes \|/)
  // The runner logs the picked fields, never the raw Cashfree body.
  assert.doesNotMatch(runner, /console\.log\([^\n]*res\.body/)
  assert.match(runner, /\.replace\(\/\\S\+@\\S\+\/g, '<email>'\)/)
})
