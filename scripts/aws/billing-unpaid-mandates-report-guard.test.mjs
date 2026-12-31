import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { guardAction } from './guard-value.mjs'

// Owner (31 Dec): the read-only report on plain purchases approved but never charged, grouped by plan, interval,
// payment method and environment, plus one case in detail (one Organization Pro yearly plain purchase approved on
// 1 Dec 2026). The database is read in one READ ONLY transaction that is rolled back; Cashfree is read with GET only;
// nothing is written. The repository is public, so the log carries labels, dates and counts only.
const actionPath = 'scripts/aws/billing-unpaid-mandates-report-action.txt'
const workflowPath = '.github/workflows/aws-billing-unpaid-mandates-report.yml'
const hostPath = 'scripts/aws/billing-unpaid-mandates-report.sh'
const remotePath = 'scripts/aws/billing-unpaid-mandates-report-remote.py'
const testPath = 'scripts/aws/billing-unpaid-mandates-report-guard.test.mjs'
const read = (path) => readFileSync(path, 'utf8')

const DATA_API_READ = new Set(['begin-transaction', 'execute-statement', 'rollback-transaction'])
const NAMES = ['unpaid', 'case', 'case_payments']
// Only these two statements select the Cashfree subscription reference, and only as "ref" (used for the GETs).
const WITH_REF = ['unpaid', 'case']
const FORBIDDEN_OUTPUT = /\b(profile_id|company_id|created_by|cf_subscription_id|subscription_session_id|cf_payment_id|provider_payment_id|email|name|phone)\b|\b[cpa]\.id\b/i
// Values planted in the fakes: none of them may ever be printed.
const SECRETS = /snss_|cf_sub|asha|example\.com|4111|XXXX1111|client_secret_value|CF_CLIENT_ID_123|9876543210|6f1c2d4e/

function python(code) {
  const result = spawnSync('python3', ['-I', '-c', `
import importlib.util, json
spec = importlib.util.spec_from_file_location("r", "${remotePath}")
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
${code}
print("ok")
`], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /ok\n$/)
  return result.stdout
}

const statements = () => JSON.parse(python('print(json.dumps(r.statements()))').split('\n')[0])

test('the report is staging-only, exact-head and armed by an owner-merged guard', () => {
  for (const path of [actionPath, workflowPath, hostPath, remotePath]) assert.equal(existsSync(path), true, `${path} must exist`)
  const action = guardAction(read(actionPath))
  assert.ok(['plan', 'report-once'].includes(action), `Unexpected billing unpaid mandates report action: ${action}`)
  const workflow = read(workflowPath)
  assert.match(workflow, /^name: AWS Billing Unpaid Mandates Report\n/)
  assert.match(workflow, /feat\/aws-native-phase-0-1/)
  assert.match(workflow, /workflow_dispatch:/)
  assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
  assert.equal((workflow.match(/GUARD_FILE: scripts\/aws\/billing-unpaid-mandates-report-action\.txt/g) ?? []).length, 2)
  assert.match(workflow, /environment:\s*staging\n/)
  assert.match(workflow, /environment:\s*staging-apply\n/)
  assert.match(workflow, /plan\|discover\) echo "approval=false"/)
  assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
  assert.match(workflow, /node --test scripts\/aws\/billing-unpaid-mandates-report-guard\.test\.mjs/)
  assert.match(workflow, /export BILLING_UNPAID_REPORT_EXPECTED_SHA=\{sha\}\n\s+bash scripts\/aws\/billing-unpaid-mandates-report\.sh/)
  assert.match(workflow, /if \[\[ "\$ACTION" == report-once \]\]; then\n\s+grep -Eqx 'BILL_UNPAID_TOTAL /)
  assert.match(workflow, /grep -Eqx 'BILL_CASE selector=organization_pro_year_plain_purchase_approved_2026_12_01_ist matches=\[0-9\]\+'/)
  assert.match(workflow, /grep -qx 'BILLING_UNPAID_REPORT_COMPLETE=true'/)
  assert.match(workflow, /else\n\s+grep -qx 'BILLING_UNPAID_REPORT_PLAN_ONLY_NO_REPORT'/)
  for (const path of [hostPath, remotePath, actionPath, testPath, workflowPath]) {
    assert.ok(workflow.split('\njobs:')[0].includes(`- ${path}\n`), `the workflow must trigger on ${path}`)
  }
  assert.match(workflow, /RUNNER_FILES: "[^"]*scripts\/aws\/billing-unpaid-mandates-report-remote\.py[^"]*"/)
  assert.match(read('.github/workflows/aws-infra-ci.yml'), /run: node --test scripts\/aws\/billing-unpaid-mandates-report-guard\.test\.mjs/)
})

test('the host wrapper: plan reads nothing; report-once refuses a moved branch; stderr never reaches the log', () => {
  const host = read(hostPath)
  const plan = host.indexOf('echo "BILLING_UNPAID_REPORT_PLAN_ONLY_NO_REPORT"')
  assert.ok(plan > 0 && plan < host.indexOf('python3 -I scripts/aws/billing-unpaid-mandates-report-remote.py 2>/dev/null\n', plan), 'plan exits before the report')
  assert.match(host, /plan\)\n\s+echo "BILLING_UNPAID_REPORT_PLAN_ONLY_NO_REPORT"\n\s+exit 0/)
  assert.match(host, /report-once\)\n(?:\s+#.*\n)*\s+\[\[ "\$\(bash scripts\/aws\/branch-head\.sh refs\/heads\/feat\/aws-native-phase-0-1 \| cut -f1\)" == "\$BILLING_UNPAID_REPORT_EXPECTED_SHA" \]\]/)
  assert.match(host, /git diff --quiet HEAD -- \\\n(?:\s+\S+ \\\n)*\s+scripts\/aws\/billing-unpaid-mandates-report-remote\.py \\\n/)
  assert.match(host, /^EXPECTED_ACCOUNT="310356785722"$/m)
  assert.equal((host.match(/python3 -I scripts\/aws\/billing-unpaid-mandates-report-remote\.py/g) ?? []).length, 1)
  assert.match(host, /^python3 -I scripts\/aws\/billing-unpaid-mandates-report-remote\.py 2>\/dev\/null$/m)
  const calls = [...host.matchAll(/\baws ([a-z0-9]+) ([a-z-]+)/g)].map((m) => `${m[1]} ${m[2]}`)
  assert.deepEqual([...new Set(calls)], ['sts get-caller-identity'])
})

test('SQL: three reads, every one read-only, with the plain-purchase selector and no ids or contact details printed', () => {
  const sql = statements()
  assert.deepEqual(Object.keys(sql), NAMES)
  const plain = "c.status in ('active', 'on_hold', 'paused') and c.trial_until is null and c.coupon_free_until is null and c.starts_at is null and coalesce(c.charge_mode, 'auto') = 'auto' and not exists (select 1 from public.plan_coupon_redemptions r where r.checkout_id = c.id) and not exists (select 1 from public.subscription_payments s where s.checkout_id = c.id and s.payment_type = 'CHARGE' and s.status = 'success')"
  const caseWhere = `c.provider_environment = 'production' and c.plan_code = 'organization_pro' and c.billing_interval = 'year' and (c.activated_at at time zone 'Asia/Kolkata')::date = date '2026-12-01' and ${plain}`
  for (const [name, statement] of Object.entries(sql)) {
    assert.match(statement, /^\s*(select|with)\b/i, name)
    assert.doesNotMatch(statement, /;|\$[0-9]|--|\/\*/, name)
    assert.doesNotMatch(statement, /\b(insert|update|delete|truncate|alter|drop|create|grant|copy|call|do|lock|set|for update)\s/i, name)
    assert.ok(statement.includes(plain), `${name}: plain purchase, approved, never charged`)
    const selectList = statement.match(/^\s*select\s+([\s\S]*?)\s+from public\.(subscription_checkouts|subscription_payments) [cp] /i)[1]
    const withoutRef = selectList.replace(/, c\.provider_subscription_id as ref$/, '')
    assert.equal(withoutRef !== selectList, WITH_REF.includes(name), `${name}: ref only where the GETs need it`)
    assert.doesNotMatch(withoutRef.replace(/a\.provider_subscription_id = c\.provider_subscription_id|e\.provider_reference = c\.provider_subscription_id/g, ''), /provider_subscription_id|provider_reference/, name)
    // An id may order the access subquery (latest row first), never be selected.
    assert.doesNotMatch(withoutRef.replaceAll('order by a.updated_at desc, a.id desc limit 1)', ')'), FORBIDDEN_OUTPUT, `${name} selects an identifier or contact detail`)
  }
  assert.ok(sql.case.endsWith(`where ${caseWhere}`))
  assert.ok(sql.case_payments.includes(`where ${caseWhere} order by p.created_at`))
  assert.ok(sql.unpaid.includes(`from public.subscription_checkouts c where ${plain} order by `))
  assert.ok(sql.unpaid.includes("e.action in ('access_started', 'access_restored', 'access_linked_to_mandate')) as access_grants"))
  assert.ok(sql.unpaid.includes("a.status in ('trialing', 'active', 'past_due') and (a.current_period_ends_at is null or a.current_period_ends_at > now())) as has_access"))
  python(`assert r.CASE_WHERE == ${JSON.stringify(caseWhere)}; assert r.PLAIN_UNPAID_WHERE == ${JSON.stringify(plain)}`)
})

test('every AWS call reads; all SQL runs in one READ ONLY transaction with a 30 s timeout that is always rolled back', () => {
  const remote = read(remotePath)
  const calls = [...remote.matchAll(/aws\("([a-z0-9-]+)", "([a-z0-9-]+)"/g)].map((m) => [m[1], m[2]])
  assert.ok(calls.length >= 5)
  for (const [service, action] of calls) {
    const allowed = (service === 'rds' && action === 'describe-db-clusters') || (service === 'rds-data' && DATA_API_READ.has(action))
      || (service === 'secretsmanager' && action === 'get-secret-value')
    assert.ok(allowed, `${service} ${action} is not a read-only call`)
  }
  assert.equal(calls.filter(([s, a]) => s === 'rds-data' && a === 'begin-transaction').length, 1)
  assert.match(remote, /aws\("secretsmanager", "get-secret-value", "--secret-id", CASHFREE_SECRET_ID, "--query", "SecretString"\)/)
  assert.match(remote, /^CASHFREE_SECRET_ID = "sea-n-shore\/staging\/cashfree"$/m)
  assert.doesNotMatch(remote, /commit-transaction|batch-execute|put-object|s3api|delete-|create-|update-|"--parameters"/i)
  assert.equal((remote.match(/subprocess\.run\(/g) ?? []).length, 1)
  assert.match(remote, /"SET TRANSACTION READ ONLY"/)
  assert.match(remote, /"SET LOCAL statement_timeout = '30s'"/)
  assert.match(remote, /assert re\.match\(r"\^\\s\*\(select\|with\)\\b", statement, re\.I\)/)
  assert.match(remote, /finally:\n(?:\s+#.*\n)*\s+aws\("rds-data", "rollback-transaction", "--resource-arn", arn, "--secret-arn", secret, "--transaction-id", txid\)/)
  assert.match(remote, /^REQUIRED_MIGRATION = "0121_trial_terms"$/m)
  assert.doesNotMatch(remote, /sys\.stderr|file=/, 'nothing is ever written to stderr')
})

test('Cashfree is read with GET only: GET /subscriptions/{id} and GET /subscriptions/{id}/payments, nothing else', () => {
  const remote = read(remotePath)
  assert.equal((remote.match(/urllib\.request\.Request\(/g) ?? []).length, 1)
  assert.match(remote, /urllib\.request\.Request\(url, headers=headers, method="GET"\)/)
  assert.doesNotMatch(remote, /method="(POST|PUT|PATCH|DELETE)"|data=|\/manage|\/subscriptions\/pay|\/plans|x-idempotency-key/i)
  assert.equal((remote.match(/https:\/\//g) ?? []).length, 2)
  assert.match(remote, /CASHFREE_BASES = \{"sandbox": "https:\/\/sandbox\.cashfree\.com\/pg", "production": "https:\/\/api\.cashfree\.com\/pg"\}/)
  python(`
seen = []
class Response:
    status = 200
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def read(self): return b'{"subscription_id": "snss_1", "subscription_status": "ACTIVE"}'
def fake_urlopen(request, timeout):
    seen.append((request.get_method(), request.full_url, dict(request.header_items()), request.data))
    return Response()
r.urllib.request.urlopen = fake_urlopen
keys = {"environment": "production", "client_id": "CF_CLIENT_ID_123", "client_secret": "client_secret_value"}
assert r.cashfree_get(keys, "snss_1")[0] == 200
assert r.cashfree_get(keys, "snss_1", "/payments")[0] == 200
assert r.cashfree_get({**keys, "environment": "sandbox"}, "snss 1")[0] == 200
for bad_suffix in ["/manage", "/payments/x/manage", "?x=1", "/../pay"]:
    assert r.cashfree_get(keys, "snss_1", bad_suffix) == (None, None)
for bad_ref in ["../pay", "snss/1", "", None, "a" * 251, "snss_1?x"]:
    assert r.cashfree_get(keys, bad_ref) == (None, None)
assert [s[0] for s in seen] == ["GET", "GET", "GET"], seen
assert [s[1] for s in seen] == ["https://api.cashfree.com/pg/subscriptions/snss_1", "https://api.cashfree.com/pg/subscriptions/snss_1/payments", "https://sandbox.cashfree.com/pg/subscriptions/snss%201"], seen
assert all(s[3] is None for s in seen)
assert seen[0][2]["X-api-version"] == "2026-01-01"
`)
})

test('the Cashfree keys come from the app secret and are refused unless complete', () => {
  python(`
def fake(secret):
    r.aws = lambda *args: secret
    return r.cashfree_keys()
assert fake(json.dumps({"client_id": "CF_CLIENT_ID_123", "client_secret": "s", "environment": "production"})) == {"environment": "production", "client_id": "CF_CLIENT_ID_123", "client_secret": "s"}
assert fake(json.dumps({"client_id": "CF_CLIENT_ID_123", "client_secret": "s"}))["environment"] == "sandbox"
assert fake(json.dumps({"client_id": "CF_CLIENT_ID_123", "client_secret": "s", "environment": "live"}))["environment"] == "production"
for bad in [None, "", "not json", json.dumps([1]), json.dumps({"client_id": "x y", "client_secret": "s"}),
            json.dumps({"client_id": "CF_CLIENT_ID_123", "client_secret": ""}), json.dumps({"client_id": "CF_CLIENT_ID_123", "client_secret": "s", "environment": "mars"})]:
    assert fake(bad) is None, bad
`)
})

// Rows as the Data API returns them. "ref" values are Cashfree ids: they must never be printed.
const UNPAID = [
  { env: 'production', plan: 'organization_pro', every: 'year', method: 'card', approved: '2026-12-01', has_access: true, access_grants: 3, ref: 'snss_case_1' },
  { env: 'production', plan: 'creator_pro', every: 'month', method: 'upi', approved: '2026-12-20', has_access: true, access_grants: 1, ref: 'snss_upi_2' },
  { env: 'production', plan: 'creator_pro', every: 'month', method: 'upi', approved: '2026-12-10', has_access: false, access_grants: 2, ref: 'snss_upi_3' },
  { env: 'production', plan: 'creator_pro', every: 'month', method: 'upi', approved: '2026-12-15', has_access: false, access_grants: 1, ref: 'snss_upi_4' },
  { env: 'sandbox', plan: 'creator_pro', every: 'year', method: 'asha@example.com', approved: 'none', has_access: false, access_grants: 0, ref: 'snss_sbx_5' },
]
const CASE = [{ env: 'production', status: 'active', cashfree_here: 'ACTIVE', method: 'card', next_charge_at: '2027-12-01T04:30Z', paid_through_at: 'none', access_ends_at: '2027-01-03T18:30Z', access_status: 'active', ref: 'snss_case_1' }]
const CASE_PAYMENTS = [{ kind: 'AUTH', status: 'success', paise: 100, scheduled: 'none', paid: '2026-12-01T06:02Z', recorded: '2026-12-01T06:03Z' }]
// Cashfree answers, as GET returns them (with ids, card details and the customer, which must never be printed).
const CF = {
  snss_case_1: { subscription_id: 'snss_case_1', cf_subscription_id: 'cf_sub_99', subscription_status: 'ACTIVE', subscription_first_charge_time: null, next_schedule_date: '2027-12-01T10:00:00+05:30', customer_details: { customer_email: 'asha@example.com', customer_phone: '9876543210' }, authorization_details: { authorization_status: 'ACTIVE', payment_method: { card: { card_number: 'XXXX1111' } } } },
  snss_upi_2: { subscription_id: 'snss_upi_2', subscription_status: 'ACTIVE', next_schedule_date: '2027-01-20' },
  snss_upi_3: { subscription_id: 'snss_upi_3', subscription_status: 'ON_HOLD', next_schedule_date: '2027-01-09T23:00:00Z' },
}
const CF_PAYMENTS = [
  { cf_payment_id: 'cf_pay_1', payment_id: 'snss_case_1_auth', payment_type: 'AUTH', payment_status: 'SUCCESS', payment_amount: 1, payment_schedule_date: null, payment_initiated_date: '2026-12-01T11:31:02+05:30', payment_completion_time: '2026-12-01 11:32:00', customer_email: 'asha@example.com' },
  { cf_payment_id: 'cf_pay_2', payment_type: 'CHARGE', payment_status: 'PENDING', payment_amount: '14999.00', payment_schedule_date: '2027-12-01T10:00:00+05:30 asha@example.com' },
]

function reportLines(keys, extra = '') {
  const out = python(`
answers = json.loads(${JSON.stringify(JSON.stringify({ unpaid: UNPAID, case: CASE, case_payments: CASE_PAYMENTS }))})
cf = json.loads(${JSON.stringify(JSON.stringify(CF))})
payments = json.loads(${JSON.stringify(JSON.stringify(CF_PAYMENTS))})
calls = []
def get(keys, ref, suffix=""):
    calls.append((ref, suffix))
    if suffix == "/payments":
        return (200, {"data": payments}) if ref == "snss_case_1" else (404, None)
    return (200, cf[ref]) if ref in cf else (500, None)
keys = ${keys}
${extra}
lines = r.report(answers, keys, get)
print(json.dumps({"lines": lines, "calls": calls}))
`)
  return JSON.parse(out.split('\n')[0])
}

test('the report lines: grouped counts and dates, the case as Cashfree and we have it, nothing personal', () => {
  const { lines, calls } = reportLines('{"environment": "production", "client_id": "CF_CLIENT_ID_123", "client_secret": "client_secret_value"}')
  assert.deepEqual(lines, [
    'BILLING_UNPAID_REPORT read-only, labels, dates and counts only (no ids, names, emails or Cashfree ids)',
    'BILL_CASHFREE_KEYS environment=production',
    'BILL_UNPAID production creator_pro month method=upi n=3 approved_first=2026-12-10 approved_last=2026-12-20 next_schedule_first=2027-01-10 next_schedule_last=2027-01-20 cashfree_read=2 with_access=1 waiting_access_more_than_once=1',
    'BILL_UNPAID production organization_pro year method=card n=1 approved_first=2026-12-01 approved_last=2026-12-01 next_schedule_first=2027-12-01 next_schedule_last=2027-12-01 cashfree_read=1 with_access=1 waiting_access_more_than_once=1',
    'BILL_UNPAID sandbox creator_pro year method=other n=1 approved_first=none approved_last=none next_schedule_first=none next_schedule_last=none cashfree_read=0 with_access=0 waiting_access_more_than_once=0',
    'BILL_UNPAID_TOTAL n=5 cashfree_read=3 with_access=2 waiting_access_more_than_once=2',
    'BILL_CASE selector=organization_pro_year_plain_purchase_approved_2026_12_01_ist matches=1',
    'BILL_CASE_CASHFREE status=ACTIVE first_charge_time=none next_schedule_date=2027-12-01T10:00:00+05:30 next_schedule_date_ist=2027-12-01 authorization_method=card authorization_status=ACTIVE',
    'BILL_CASE_CASHFREE_PAYMENTS n=2',
    'BILL_CASE_CASHFREE_PAYMENT type=AUTH status=SUCCESS rupees=1.00 scheduled=none initiated=2026-12-01T11:31:02+05:30 completed=2026-12-01 11:32:00',
    'BILL_CASE_CASHFREE_PAYMENT type=CHARGE status=PENDING rupees=14999.00 scheduled=other initiated=none completed=none',
    'BILL_CASE_OURS status=active cashfree_status_here=ACTIVE method=card next_charge_at=2027-12-01T04:30Z paid_through_at=none access_status=active access_ends_at=2027-01-03T18:30Z',
    'BILL_CASE_OUR_PAYMENT AUTH success rupees=1.00 scheduled=none paid=2026-12-01T06:02Z recorded=2026-12-01T06:03Z',
    'BILLING_UNPAID_REPORT_COMPLETE=true',
  ])
  assert.doesNotMatch(lines.join('\n'), SECRETS)
  // Only production mandates are read with production keys; the case once more for its payments.
  assert.deepEqual(calls, [['snss_case_1', ''], ['snss_upi_2', ''], ['snss_upi_3', ''], ['snss_upi_4', ''], ['snss_case_1', ''], ['snss_case_1', '/payments']])
})

test('without Cashfree keys the report still completes from the database; zero or several matches print the count only', () => {
  const { lines, calls } = reportLines('None')
  assert.deepEqual(calls, [])
  assert.equal(lines[1], 'BILL_CASHFREE_KEYS unavailable')
  assert.ok(lines.includes('BILL_CASE_CASHFREE unavailable'))
  assert.ok(lines.includes('BILL_CASE_CASHFREE_PAYMENTS unavailable'))
  assert.ok(lines.includes('BILL_UNPAID_TOTAL n=5 cashfree_read=0 with_access=2 waiting_access_more_than_once=2'))
  for (const matches of [0, 2]) {
    const several = reportLines('{"environment": "production", "client_id": "CF_CLIENT_ID_123", "client_secret": "client_secret_value"}',
      `answers["case"] = answers["case"] * ${matches}`)
    const at = several.lines.indexOf(`BILL_CASE selector=organization_pro_year_plain_purchase_approved_2026_12_01_ist matches=${matches}`)
    assert.ok(at > 0)
    assert.deepEqual(several.lines.slice(at + 1), ['BILLING_UNPAID_REPORT_COMPLETE=true'])
    assert.ok(several.calls.every(([, suffix]) => suffix === ''), 'no payments read for the case')
    assert.equal(several.calls.length, 4)
  }
  const none = reportLines('None', 'answers["unpaid"] = []; answers["case"] = []')
  assert.deepEqual(none.lines.slice(2), ['BILL_UNPAID none', 'BILL_UNPAID_TOTAL n=0 cashfree_read=0 with_access=0 waiting_access_more_than_once=0',
    'BILL_CASE selector=organization_pro_year_plain_purchase_approved_2026_12_01_ist matches=0', 'BILLING_UNPAID_REPORT_COMPLETE=true'])
})

test('anything but labels, dates and counts is refused, and labels and dates outside the patterns print as "other"', () => {
  python(`
base = {"unpaid": [{"env": "production", "plan": "creator_pro", "every": "month", "method": "upi", "approved": "2026-12-01", "has_access": True, "access_grants": 1, "ref": "x"}],
        "case": [], "case_payments": []}
for bad in [{"approved": "2026-12-01 asha@example.com"}, {"has_access": "yes"}, {"access_grants": "2"}, {"access_grants": -1}, {"access_grants": True}]:
    try:
        r.report({**base, "unpaid": [{**base["unpaid"][0], **bad}]}, None)
        raise SystemExit("accepted " + json.dumps(bad))
    except ValueError:
        pass
case = {"env": "production", "status": "active", "cashfree_here": "ACTIVE", "method": "card", "next_charge_at": "none", "paid_through_at": "none", "access_ends_at": "none", "access_status": "none", "ref": "x"}
for bad in [{"next_charge_at": "2027-12-01 asha"}, {"paid_through_at": "2027-12-01T00:00:00Z"}]:
    try:
        r.report({**base, "case": [{**case, **bad}]}, None)
        raise SystemExit("accepted " + json.dumps(bad))
    except ValueError:
        pass
try:
    r.report({**base, "case": [case], "case_payments": [{"kind": "AUTH", "status": "success", "paise": "100", "scheduled": "none", "paid": "none", "recorded": "none"}]}, None)
    raise SystemExit("accepted a text amount")
except ValueError:
    pass
assert r.shown_time("2027-12-01") == "2027-12-01"
assert r.shown_time("2027-12-01T10:00:00.123+05:30") == "2027-12-01T10:00:00.123+05:30"
for bad in ["2027-12-01 asha@example.com", "snss_1", "1 Dec 2027", "2027-12-01T10:00:00+05:30x", 20271201]:
    assert r.shown_time(bad) == "other", bad
assert r.shown_time(None) == "none"
assert r.ist_date("2027-11-30T19:00:00Z") == "2027-12-01"
assert r.ist_date("2027-12-01") == "2027-12-01"
assert r.ist_date("2027-12-01T00:00:00+05:30") == "2027-12-01"
assert r.ist_date("2027-12-01T23:59:00+05:30") == "2027-12-01"
assert r.ist_date("2027-11-30T18:29:00Z") == "2027-11-30"
assert r.ist_date("garbage") is None
assert r.method_label({"card": {"card_number": "XXXX1111"}}) == "card"
assert r.method_label("UPI_AUTOPAY") == "upi"
assert r.method_label({"enach": {"account_number": "9876543210"}}) == "enach"
assert r.method_label("asha@example.com") == "other"
assert r.method_label(None) == "none"
assert r.rupees_from_cashfree("14999.00") == "14999.00" and r.rupees_from_cashfree(1) == "1.00"
assert r.rupees_from_cashfree("x") == "other" and r.rupees_from_cashfree(True) == "other" and r.rupees_from_cashfree(None) == "none"
`)
})

// A fake aws CLI: the Data API with canned rows by statement, the Cashfree secret, and a record of every call.
const FAKE_AWS = String.raw`#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
with open(os.environ["FAKE_AWS_LOG"], "a") as log:
    log.write(json.dumps(args) + "\n")
service, action = args[0], args[1]
def opt(name):
    return args[args.index(name) + 1] if name in args else None
def reply(value):
    print(json.dumps(value)); sys.exit(0)
if (service, action) == ("rds", "describe-db-clusters"):
    reply({"DBClusters": [{"DBClusterArn": "arn:aws:rds:ap-south-1:310356785722:cluster:sea-n-shore-staging-aurora", "MasterUserSecret": {"SecretArn": "arn:secret"}}]})
if (service, action) == ("rds-data", "begin-transaction"):
    reply({"transactionId": "tx1"})
if (service, action) == ("rds-data", "rollback-transaction"):
    reply({"transactionStatus": "Rollback Complete"})
if (service, action) == ("secretsmanager", "get-secret-value"):
    # Production keys are never used by a test: the secret here is unusable, so no Cashfree call can happen.
    reply("not a json secret")
if (service, action) == ("rds-data", "execute-statement"):
    sql = opt("--sql")
    if sql.startswith("SET "):
        reply({})
    answers = json.loads(os.environ["FAKE_ANSWERS"])
    if "sea_n_shore_applied_migrations" in sql:
        name = "migration"
    elif "as access_grants" in sql:
        name = "unpaid"
    elif "as recorded" in sql:
        name = "case_payments"
    else:
        name = "case"
    if answers.get(name) == "error":
        sys.stderr.write("An error occurred (BadRequestException): ERROR: column x does not exist\n"); sys.exit(254)
    reply({"formattedRecords": json.dumps(answers[name])})
sys.stderr.write("unexpected call\n"); sys.exit(1)
`

const ANSWERS = { migration: [{ n: 1 }], unpaid: UNPAID, case: CASE, case_payments: CASE_PAYMENTS }

function runReport(answers = ANSWERS) {
  const dir = mkdtempSync(join(tmpdir(), 'billing-unpaid-report-'))
  writeFileSync(join(dir, 'aws'), FAKE_AWS)
  chmodSync(join(dir, 'aws'), 0o755)
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_AWS_LOG: join(dir, 'calls.log'), FAKE_ANSWERS: JSON.stringify(answers) }
  const result = spawnSync('python3', ['-I', remotePath], { env, encoding: 'utf8' })
  const calls = existsSync(join(dir, 'calls.log')) ? read(join(dir, 'calls.log')).trim().split('\n').map((line) => JSON.parse(line)) : []
  return { result, calls }
}

test('end to end against a fake: one rolled-back READ ONLY transaction, the secret read once, nothing written or printed that identifies anyone', () => {
  const { result, calls } = runReport()
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(result.stderr, '')
  const lines = result.stdout.trim().split('\n')
  assert.equal(lines[0], 'BILLING_UNPAID_REPORT read-only, labels, dates and counts only (no ids, names, emails or Cashfree ids)')
  assert.equal(lines[1], 'BILL_CASHFREE_KEYS unavailable')
  assert.ok(lines.includes('BILL_UNPAID_TOTAL n=5 cashfree_read=0 with_access=2 waiting_access_more_than_once=2'))
  assert.ok(lines.includes('BILL_CASE selector=organization_pro_year_plain_purchase_approved_2026_12_01_ist matches=1'))
  assert.equal(lines.at(-1), 'BILLING_UNPAID_REPORT_COMPLETE=true')
  assert.doesNotMatch(result.stdout, SECRETS)
  for (const [service, action] of calls) {
    assert.ok((service === 'rds' && action === 'describe-db-clusters') || (service === 'rds-data' && DATA_API_READ.has(action))
      || (service === 'secretsmanager' && action === 'get-secret-value'), `${service} ${action}`)
  }
  const secretCalls = calls.filter(([service]) => service === 'secretsmanager')
  assert.equal(secretCalls.length, 1)
  assert.equal(secretCalls[0][secretCalls[0].indexOf('--secret-id') + 1], 'sea-n-shore/staging/cashfree')
  assert.equal(calls.filter(([, a]) => a === 'begin-transaction').length, 1)
  assert.equal(calls.filter(([, a]) => a === 'rollback-transaction').length, 1)
  const sql = calls.filter(([, a]) => a === 'execute-statement').map((call) => call[call.indexOf('--sql') + 1])
  assert.deepEqual(sql.slice(0, 2), ['SET TRANSACTION READ ONLY', "SET LOCAL statement_timeout = '30s'"])
  assert.equal(sql.length, 2 + 1 + NAMES.length)
  for (const call of calls.filter(([, a]) => a === 'execute-statement')) assert.equal(call[call.indexOf('--transaction-id') + 1], 'tx1')
  // The transaction is rolled back before the Cashfree secret is read.
  assert.ok(calls.findIndex(([, a]) => a === 'rollback-transaction') < calls.findIndex(([s]) => s === 'secretsmanager'))
})

test('refuses without migration 0121, on a failed statement, or on anything but labels, dates and counts; still rolls back', () => {
  const cases = [
    [{ ...ANSWERS, migration: [{ n: 0 }] }, 'migration'],
    [{ ...ANSWERS, unpaid: 'error' }, 'query'],
    [{ ...ANSWERS, unpaid: [{ ...UNPAID[0], access_grants: 'asha@example.com' }] }, 'content'],
  ]
  for (const [answers, stage] of cases) {
    const { result, calls } = runReport(answers)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, `BILLING_UNPAID_REPORT=FAIL stage=${stage}\n`)
    assert.equal(result.stderr, '')
    assert.equal(calls.filter(([, a]) => a === 'rollback-transaction').length, 1, stage)
    assert.ok(!result.stdout.includes('asha') && !result.stdout.includes('column x'))
  }
})
