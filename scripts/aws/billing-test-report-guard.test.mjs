import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { guardAction } from './guard-value.mjs'

// Owner (2 Dec): after the supervised LIVE Cashfree test, the read-only check from the database (counts only) that every
// auto-pay setup created inside the committed window is closed here and at Cashfree, that no future charge is scheduled
// for them, and their payments by type, status and amount. All SQL runs in one READ ONLY transaction that is rolled
// back; nothing is written. The repository is public, so the log carries labels and counts only.
const actionPath = 'scripts/aws/billing-test-report-action.txt'
const windowPath = 'scripts/aws/billing-test-report-window.txt'
const workflowPath = '.github/workflows/aws-billing-test-report.yml'
const hostPath = 'scripts/aws/billing-test-report.sh'
const remotePath = 'scripts/aws/billing-test-report-remote.py'
const read = (path) => readFileSync(path, 'utf8')

const DATA_API_READ = new Set(['begin-transaction', 'execute-statement', 'rollback-transaction'])
const NAMES = ['setups', 'state', 'payments', 'charges', 'all_scheduled', 'first_charge']
const WINDOWED = ['setups', 'state', 'payments', 'charges']
const FORBIDDEN_OUTPUT = /\b(profile_id|company_id|created_by|provider_subscription_id|cf_subscription_id|subscription_session_id|cf_payment_id|provider_payment_id|email|name|phone)\b|\b[cp]\.id\b/i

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

function statements(start = '2026-12-02T15:00:00Z', end = '2026-12-03T15:00:00Z') {
  const out = python(`print(json.dumps(r.statements(${JSON.stringify(start)}, ${JSON.stringify(end)})))`)
  return JSON.parse(out.split('\n')[0])
}

test('the report is staging-only, exact-head and armed by an owner-merged guard', () => {
  for (const path of [actionPath, windowPath, workflowPath, hostPath, remotePath]) assert.equal(existsSync(path), true, `${path} must exist`)
  const action = guardAction(read(actionPath))
  assert.ok(['plan', 'report-once'].includes(action), `Unexpected billing test report action: ${action}`)
  const workflow = read(workflowPath)
  assert.match(workflow, /^name: AWS Billing Test Report\n/)
  assert.match(workflow, /feat\/aws-native-phase-0-1/)
  assert.match(workflow, /workflow_dispatch:/)
  assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
  assert.equal((workflow.match(/GUARD_FILE: scripts\/aws\/billing-test-report-action\.txt/g) ?? []).length, 2)
  assert.match(workflow, /environment:\s*staging\n/)
  assert.match(workflow, /environment:\s*staging-apply\n/)
  assert.match(workflow, /plan\|discover\) echo "approval=false"/)
  assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
  assert.match(workflow, /node --test scripts\/aws\/billing-test-report-guard\.test\.mjs/)
  assert.match(workflow, /export BILLING_TEST_REPORT_EXPECTED_SHA=\{sha\}\n\s+bash scripts\/aws\/billing-test-report\.sh/)
  assert.match(workflow, /if \[\[ "\$ACTION" == report-once \]\]; then\n\s+grep -Eqx 'BILL_WINDOW /)
  assert.match(workflow, /grep -Eqx 'BILL_STATE not_closed_at_cashfree=\[0-9\]\+ open_here=\[0-9\]\+ future_charge=\[0-9\]\+'/)
  assert.match(workflow, /grep -qx 'BILLING_TEST_REPORT_COMPLETE=true'/)
  assert.match(workflow, /else\n\s+grep -qx 'BILLING_TEST_REPORT_PLAN_ONLY_NO_REPORT'/)
  for (const path of [hostPath, remotePath, windowPath, actionPath, 'scripts/aws/billing-test-report-guard.test.mjs', workflowPath]) {
    assert.ok(workflow.split('\njobs:')[0].includes(`- ${path}\n`), `the workflow must trigger on ${path}`)
  }
  assert.match(workflow, /RUNNER_FILES: "[^"]*scripts\/aws\/billing-test-report-window\.txt[^"]*"/)
  assert.match(read('.github/workflows/aws-infra-ci.yml'), /run: node --test scripts\/aws\/billing-test-report-guard\.test\.mjs/)
})

test('the host wrapper: plan reads nothing; report-once refuses a moved branch; stderr never reaches the log', () => {
  const host = read(hostPath)
  const plan = host.indexOf('echo "BILLING_TEST_REPORT_PLAN_ONLY_NO_REPORT"')
  assert.ok(plan > 0 && plan < host.indexOf('python3 -I scripts/aws/billing-test-report-remote.py 2>/dev/null\n', plan), 'plan exits before the report')
  assert.ok(host.indexOf('--check-window') < plan, 'the window is checked before the plan exits')
  assert.match(host, /plan\)\n\s+echo "BILLING_TEST_REPORT_PLAN_ONLY_NO_REPORT"\n\s+exit 0/)
  assert.match(host, /report-once\)\n(?:\s+#.*\n)*\s+\[\[ "\$\(bash scripts\/aws\/branch-head\.sh refs\/heads\/feat\/aws-native-phase-0-1 \| cut -f1\)" == "\$BILLING_TEST_REPORT_EXPECTED_SHA" \]\]/)
  assert.match(host, /git diff --quiet HEAD -- \\\n(?:\s+\S+ \\\n)*\s+scripts\/aws\/billing-test-report-window\.txt \\\n/)
  assert.match(host, /^EXPECTED_ACCOUNT="310356785722"$/m)
  assert.match(host, /^python3 -I scripts\/aws\/billing-test-report-remote\.py --check-window 2>\/dev\/null$/m)
  assert.match(host, /^python3 -I scripts\/aws\/billing-test-report-remote\.py 2>\/dev\/null$/m)
  const calls = [...host.matchAll(/\baws ([a-z0-9]+) ([a-z-]+)/g)].map((m) => `${m[1]} ${m[2]}`)
  assert.deepEqual([...new Set(calls)], ['sts get-caller-identity'])
})

test('the window: "billing <start> <end>" in whole UTC minutes, end after start, at most 7 days', () => {
  assert.equal(read(windowPath), 'billing 2026-12-03T15:00:00Z 2026-12-10T15:00:00Z\n')
  python(`
assert r.read_window() == ("2026-12-03T15:00:00Z", "2026-12-10T15:00:00Z")
assert r.parse_window("billing 2026-12-02T15:00:00Z 2026-12-09T15:00:00Z") == ("2026-12-02T15:00:00Z", "2026-12-09T15:00:00Z")
for bad in [
    "", "plan", "none", "billing", "billing 2026-12-02T15:00:00Z",
    "cap 2026-12-02T15:00:00Z 2026-12-03T15:00:00Z",
    "billing 2026-12-02T15:00:00Z  2026-12-03T15:00:00Z", " billing 2026-12-02T15:00:00Z 2026-12-03T15:00:00Z",
    "billing 2026-12-02T15:00:00Z 2026-12-03T15:00:00Z extra", "billing 2026-12-02T15:00:00Z 2026-12-03T15:00:00Z\\n\\n",
    "billing 2026-12-02T15:00:30Z 2026-12-03T15:00:00Z", "billing 2026-12-02T15:00:00 2026-12-03T15:00:00Z",
    "billing 2026-12-02 2026-12-03", "billing 2026-12-02T15:00:00+00:00 2026-12-03T15:00:00Z",
    "billing 2026-02-30T15:00:00Z 2026-03-01T15:00:00Z", "billing 2026-12-02T25:00:00Z 2026-12-03T15:00:00Z",
    "billing 2026-12-02T15:00:00Z 2026-12-02T15:00:00Z",
    "billing 2026-12-03T15:00:00Z 2026-12-02T15:00:00Z",
    "billing 2026-12-02T15:00:00Z 2026-12-09T15:01:00Z",
    "billing 2026-12-02T15:00:00Z 2027-01-02T15:00:00Z",
    "billing \\u0662026-12-02T15:00:00Z 2026-12-03T15:00:00Z",
    "billing 2026-12-02T15:00:00Z 2026-12-03T15:00:00Z'; delete from x; --",
]:
    assert r.parse_window(bad) is None, bad
for bad in ["2026-12-02T15:00:00Z'", "2026-12-02"]:
    try:
        r.statements(bad, "2026-12-03T15:00:00Z")
        raise SystemExit("accepted " + bad)
    except AssertionError:
        pass
`)
})

test('SQL: six reads, every one read-only, windowed (setups, state, payments, charges) and with no ids or contact details in its select list', () => {
  const sql = statements()
  assert.deepEqual(Object.keys(sql), NAMES)
  const window = "c.created_at >= timestamptz '2026-12-02T15:00:00Z' and c.created_at < timestamptz '2026-12-03T15:00:00Z'"
  for (const [name, statement] of Object.entries(sql)) {
    assert.match(statement, /^\s*(select|with)\b/i, name)
    assert.doesNotMatch(statement, /;|\$[0-9]|--|\/\*/, name)
    assert.doesNotMatch(statement, /\b(insert|update|delete|truncate|alter|drop|create|grant|copy|call|do|lock|set)\s/i, name)
    assert.equal(statement.includes(window), WINDOWED.includes(name), `${name}: window filter`)
    const selectList = statement.match(/^\s*select\s+([\s\S]*?)\s+from\s/i)[1]
    assert.doesNotMatch(selectList, FORBIDDEN_OUTPUT, `${name} selects an identifier or contact detail`)
  }
  assert.match(sql.setups, /^select c\.provider_environment as env, c\.plan_code as plan, c\.billing_interval as every, \(c\.coupon_free_until is not null\) as coupon, coalesce\(c\.charge_mode, 'auto'\) as mode, coalesce\(c\.payment_method, 'none'\) as method, c\.status, coalesce\(c\.provider_status, 'none'\) as cashfree, count\(\*\)::int as n from public\.subscription_checkouts c where /)
  assert.match(sql.setups, /group by 1, 2, 3, 4, 5, 6, 7, 8 order by 1, 2, 3, 4, 5, 6, 7, 8$/)
  assert.ok(sql.state.includes("coalesce(c.provider_status, 'none') not in ('CANCELLED', 'CUSTOMER_CANCELLED', 'COMPLETED', 'EXPIRED', 'LINK_EXPIRED', 'CARD_EXPIRED'))::int as not_closed_at_cashfree"))
  assert.ok(sql.state.includes("c.status in ('created', 'pending_approval', 'active', 'on_hold', 'paused'))::int as open_here"))
  assert.ok(sql.state.includes("c.status in ('active', 'on_hold') and c.next_charge_at > now())::int as future_charge"))
  assert.match(sql.payments, /^select p\.payment_type as kind, p\.status, p\.amount_minor as paise, count\(\*\)::int as n from public\.subscription_payments p join public\.subscription_checkouts c on c\.id = p\.checkout_id where .* group by 1, 2, 3 order by 1, 2, 3$/)
  assert.equal(sql.all_scheduled, "select c.provider_environment as env, count(*)::int as n from public.subscription_checkouts c where c.status in ('active', 'on_hold') and c.next_charge_at > now() group by 1 order by 1")
  // Owner (7 Dec): mandates charged straight away only (no trial, no later start, no coupon charged by Sea N Shore).
  assert.match(sql.first_charge, /where coalesce\(c\.charge_mode, 'auto'\) = 'auto' and c\.starts_at is null and c\.activated_at is not null\) mandates group by 1, 2, 3, 4 order by 1, 2, 3, 4$/)
  assert.ok(sql.first_charge.includes("ap.payment_type = 'AUTH' and ap.status = 'success') as auth_paise"))
  assert.ok(sql.first_charge.includes("fc.payment_type = 'CHARGE' and fc.status = 'success') as first_charge_hours"))
  for (const sub of sql.first_charge.matchAll(/\(select ([\s\S]*?) from /g)) assert.doesNotMatch(sub[1], FORBIDDEN_OUTPUT)
})

test('every AWS call reads; all SQL runs in one READ ONLY transaction with a 30 s timeout that is always rolled back', () => {
  const remote = read(remotePath)
  const calls = [...remote.matchAll(/aws\("([a-z0-9-]+)", "([a-z0-9-]+)"/g)].map((m) => [m[1], m[2]])
  assert.ok(calls.length >= 5)
  for (const [service, action] of calls) {
    const allowed = (service === 'rds' && action === 'describe-db-clusters') || (service === 'rds-data' && DATA_API_READ.has(action))
      || (service === 'logs' && action === 'filter-log-events')
    assert.ok(allowed, `${service} ${action} is not a read-only call`)
  }
  assert.equal(calls.filter(([s, a]) => s === 'rds-data' && a === 'begin-transaction').length, 1)
  assert.doesNotMatch(remote, /commit-transaction|batch-execute|put-object|s3api|delete-|create-|update-|secretsmanager|get-secret-value|https?:/i)
  assert.equal((remote.match(/subprocess\.run\(/g) ?? []).length, 1)
  assert.match(remote, /"SET TRANSACTION READ ONLY"/)
  assert.match(remote, /"SET LOCAL statement_timeout = '30s'"/)
  assert.match(remote, /assert re\.match\(r"\^\\s\*\(select\|with\)\\b", statement, re\.I\)/)
  assert.match(remote, /finally:\n(?:\s+#.*\n)*\s+aws\("rds-data", "rollback-transaction", "--resource-arn", arn, "--secret-arn", secret, "--transaction-id", txid\)/)
  assert.match(remote, /^REQUIRED_MIGRATION = "0115_plan_coupon_discounts"$/m)
  assert.doesNotMatch(remote, /sys\.stderr|file=/, 'nothing is ever written to stderr')
})

test('the six line types, from fake rows; unknown labels print as "other"; anything but counts is refused', () => {
  python(`
answers = {
    "setups": [
        {"env": "production", "plan": "creator_pro", "every": "month", "coupon": False, "mode": "merchant", "method": "upi", "status": "cancelled", "cashfree": "CUSTOMER_CANCELLED", "n": 2},
        {"env": "production", "plan": "organization_pro", "every": "year", "coupon": True, "mode": "auto", "method": "none", "status": "ended", "cashfree": "none", "n": 1},
        {"env": "sandbox", "plan": "creator_pro", "every": "month", "coupon": False, "mode": "merchant", "method": "asha@example.com", "status": "active", "cashfree": "cf_sub_123 asha@example.com", "n": 1},
    ],
    "state": [{"not_closed_at_cashfree": 1, "open_here": 1, "future_charge": 0}],
    "payments": [
        {"kind": "AUTH", "status": "success", "paise": 100, "n": 2},
        {"kind": "CHARGE", "status": "success", "paise": 49900, "n": 1},
        {"kind": "CHARGE", "status": "failed", "paise": 5, "n": 1},
        {"kind": "CHARGE", "status": "pending", "paise": 0, "n": 3},
    ],
    "charges": [
        {"status": "success", "paise": 500, "scheduled_for": "2026-12-04T18:10Z", "notice": True, "raw": "SUCCESS", "n": 1},
        {"status": "pending", "paise": 1000, "scheduled_for": "2026-12-06T20:15Z", "notice": False, "raw": "RAISE_ERROR", "n": 1},
        {"status": "failed", "paise": 500, "scheduled_for": "none", "notice": False, "raw": "cf_payment 9f1 asha@example.com", "n": 1},
    ],
    "all_scheduled": [{"env": "production", "n": 14}, {"env": "+919812345678", "n": 1}],
    "first_charge": [
        {"env": "production", "method": "upi", "auth_paise": 1000, "first_charge_hours": 26, "n": 2},
        {"env": "production", "method": "enach", "auth_paise": None, "first_charge_hours": None, "n": 1},
        {"env": "sandbox", "method": "asha@example.com", "auth_paise": 100, "first_charge_hours": 0, "n": 1},
    ],
}
lines = r.report_lines("2026-12-02T15:00:00Z", "2026-12-03T15:00:00Z", answers)
assert lines == [
    "BILLING_TEST_REPORT read-only, counts only (no ids, names, emails, phones or Cashfree ids)",
    "BILL_WINDOW 2026-12-02T15:00:00Z 2026-12-03T15:00:00Z",
    "BILL_SETUP production creator_pro month coupon=false mode=merchant method=upi cancelled cashfree=CUSTOMER_CANCELLED n=2",
    "BILL_SETUP production organization_pro year coupon=true mode=auto method=none ended cashfree=none n=1",
    "BILL_SETUP sandbox creator_pro month coupon=false mode=merchant method=other active cashfree=other n=1",
    "BILL_STATE not_closed_at_cashfree=1 open_here=1 future_charge=0",
    "BILL_PAYMENT AUTH success rupees=1.00 n=2",
    "BILL_PAYMENT CHARGE success rupees=499.00 n=1",
    "BILL_PAYMENT CHARGE failed rupees=0.05 n=1",
    "BILL_PAYMENT CHARGE pending rupees=0.00 n=3",
    "BILL_CHARGE success rupees=5.00 scheduled=2026-12-04T18:10Z notice=sent cashfree=SUCCESS n=1",
    "BILL_CHARGE pending rupees=10.00 scheduled=2026-12-06T20:15Z notice=not_sent cashfree=RAISE_ERROR n=1",
    "BILL_CHARGE failed rupees=5.00 scheduled=none notice=not_sent cashfree=other n=1",
    "BILL_ALL_SCHEDULED production n=14",
    "BILL_ALL_SCHEDULED other n=1",
    "BILL_FIRST_CHARGE production mode=auto method=upi auth_rupees=10.00 hours_after_approval=26 n=2",
    "BILL_FIRST_CHARGE production mode=auto method=enach auth_rupees=none hours_after_approval=none n=1",
    "BILL_FIRST_CHARGE sandbox mode=auto method=other auth_rupees=1.00 hours_after_approval=0 n=1",
    "BILLING_TEST_REPORT_COMPLETE=true",
], lines
empty = r.report_lines("2026-12-02T15:00:00Z", "2026-12-03T15:00:00Z",
                       {"setups": [], "state": [{"not_closed_at_cashfree": 0, "open_here": 0, "future_charge": 0}], "payments": [], "charges": [], "all_scheduled": [], "first_charge": []})
assert empty[2:] == ["BILL_SETUP none", "BILL_STATE not_closed_at_cashfree=0 open_here=0 future_charge=0", "BILL_PAYMENT none",
                     "BILL_CHARGE none", "BILL_ALL_SCHEDULED none", "BILL_FIRST_CHARGE none", "BILLING_TEST_REPORT_COMPLETE=true"], empty
for name, bad in [("setups", [{**answers["setups"][0], "n": "2"}]), ("setups", [{**answers["setups"][0], "coupon": "yes"}]),
                  ("setups", [{**answers["setups"][0], "n": True}]), ("state", []), ("state", answers["state"] * 2),
                  ("state", [{"not_closed_at_cashfree": -1, "open_here": 0, "future_charge": 0}]),
                  ("payments", [{**answers["payments"][0], "paise": "100"}]), ("all_scheduled", [{"env": "production", "n": 1.5}]),
                  ("charges", [{**answers["charges"][0], "notice": "yes"}]),
                  ("charges", [{**answers["charges"][0], "scheduled_for": "2026-12-04 18:10 asha@example.com"}]),
                  ("charges", [{**answers["charges"][0], "scheduled_for": "2026-12-04T18:10:00Z"}]),
                  ("charges", [{**answers["charges"][0], "paise": "500"}]),
                  ("first_charge", [{**answers["first_charge"][0], "first_charge_hours": "26"}]),
                  ("first_charge", [{**answers["first_charge"][0], "first_charge_hours": 2.5}]),
                  ("first_charge", [{**answers["first_charge"][0], "auth_paise": "100"}])]:
    try:
        r.report_lines("2026-12-02T15:00:00Z", "2026-12-03T15:00:00Z", {**answers, name: bad})
        raise SystemExit("accepted " + name)
    except ValueError:
        pass
`)
})

// A fake aws CLI: answers the Data API with canned rows by statement, records every call.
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
if (service, action) == ("rds-data", "execute-statement"):
    sql = opt("--sql")
    if sql.startswith("SET "):
        reply({})
    answers = json.loads(os.environ["FAKE_ANSWERS"])
    if "sea_n_shore_applied_migrations" in sql:
        name = "migration"
    elif "as first_charge_hours" in sql:
        name = "first_charge"
    elif "as not_closed_at_cashfree" in sql:
        name = "state"
    elif "as scheduled_for" in sql:
        name = "charges"
    elif "public.subscription_payments p" in sql:
        name = "payments"
    elif "as cashfree" in sql:
        name = "setups"
    else:
        name = "all_scheduled"
    if answers.get(name) == "error":
        sys.stderr.write("An error occurred (BadRequestException): ERROR: column x does not exist\n"); sys.exit(254)
    reply({"formattedRecords": json.dumps(answers[name])})
if (service, action) == ("logs", "filter-log-events"):
    logs = json.loads(os.environ.get("FAKE_LOGS", "[]"))
    if logs == "error":
        sys.stderr.write("An error occurred (AccessDeniedException)\n"); sys.exit(254)
    reply({"events": logs})
sys.stderr.write("unexpected call\n"); sys.exit(1)
`

const ANSWERS = {
  migration: [{ n: 1 }],
  setups: [{ env: 'production', plan: 'creator_pro', every: 'month', coupon: true, mode: 'merchant', method: 'card', status: 'cancelled', cashfree: 'CANCELLED', n: 1 }],
  state: [{ not_closed_at_cashfree: 0, open_here: 0, future_charge: 0 }],
  payments: [{ kind: 'AUTH', status: 'success', paise: 100, n: 1 }],
  charges: [{ status: 'pending', paise: 500, scheduled_for: '2026-12-04T18:10Z', notice: true, raw: 'PENDING', n: 1 }],
  all_scheduled: [{ env: 'production', n: 3 }],
  first_charge: [{ env: 'production', method: 'upi', auth_paise: 1000, first_charge_hours: 25, n: 1 }],
}

// Round 2 (6 Dec): the worker's billing log lines, as CloudWatch returns them (console.info / console.error objects
// arrive one line per event). Ids, emails and Cashfree ids in them must never be printed.
const ISSUE = '[payment_provider_issue] ' + JSON.stringify({
  event: 'cashfree_subscriptions_request_failed', method: 'POST', endpoint: '/subscriptions/pay', environment: 'production',
  error: 'provider_request_failed', httpStatus: 400, cashfreeCode: 'payment_schedule_date_invalid', cashfreeType: 'invalid_request_error',
  cashfreeMessage: 'payment_schedule_date : should be after 2026-12-06T10:20:00Z for snss_1af5d30f9e asha@example.com',
})
const LOGS = [
  { timestamp: Date.UTC(2026, 11, 5, 8, 20, 5), message: ISSUE },
  { timestamp: Date.UTC(2026, 11, 5, 8, 20, 5), message: 'billing_charge_raise_failed {' },
  { timestamp: Date.UTC(2026, 11, 5, 8, 20, 5), message: "  checkoutId: '6f1c2d4e-0000-4000-8000-123456789abc'," },
  { timestamp: Date.UTC(2026, 11, 5, 8, 20, 5), message: "  message: 'provider_request_failed'" },
  { timestamp: Date.UTC(2026, 11, 5, 8, 20, 6), message: '[billing_sweep] {' },
  { timestamp: Date.UTC(2026, 11, 5, 8, 20, 6), message: '  chargesRaised: 0,' },
  { timestamp: Date.UTC(2026, 11, 5, 8, 20, 6), message: '  configured: true' },
  { timestamp: Date.UTC(2026, 11, 5, 9, 20, 6), message: ISSUE },
  { timestamp: Date.UTC(2026, 11, 5, 9, 20, 6), message: 'billing_charge_raise_failed {' },
]

function runReport(answers = ANSWERS, logs = LOGS) {
  const dir = mkdtempSync(join(tmpdir(), 'billing-test-report-'))
  writeFileSync(join(dir, 'aws'), FAKE_AWS)
  chmodSync(join(dir, 'aws'), 0o755)
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_AWS_LOG: join(dir, 'calls.log'), FAKE_ANSWERS: JSON.stringify(answers), FAKE_LOGS: JSON.stringify(logs) }
  const result = spawnSync('python3', ['-I', remotePath], { env, encoding: 'utf8' })
  const calls = existsSync(join(dir, 'calls.log')) ? read(join(dir, 'calls.log')).trim().split('\n').map((line) => JSON.parse(line)) : []
  return { result, calls }
}

test('end to end against a fake: one rolled-back READ ONLY transaction, nothing written, labels and counts only', () => {
  const { result, calls } = runReport()
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(result.stderr, '')
  assert.deepEqual(result.stdout.trim().split('\n'), [
    'BILLING_TEST_REPORT read-only, counts only (no ids, names, emails, phones or Cashfree ids)',
    'BILL_WINDOW 2026-12-03T15:00:00Z 2026-12-10T15:00:00Z',
    'BILL_SETUP production creator_pro month coupon=true mode=merchant method=card cancelled cashfree=CANCELLED n=1',
    'BILL_STATE not_closed_at_cashfree=0 open_here=0 future_charge=0',
    'BILL_PAYMENT AUTH success rupees=1.00 n=1',
    'BILL_CHARGE pending rupees=5.00 scheduled=2026-12-04T18:10Z notice=sent cashfree=PENDING n=1',
    'BILL_ALL_SCHEDULED production n=3',
    'BILL_FIRST_CHARGE production mode=auto method=upi auth_rupees=10.00 hours_after_approval=25 n=1',
    'BILL_LOG_CASHFREE cashfree_subscriptions_request_failed POST /subscriptions/pay http=400 code=payment_schedule_date_invalid type=invalid_request_error message="payment_schedule_date : should be after 2026-12-06T10:20:00Z for <x> <x>" first=2026-12-05T08:20Z last=2026-12-05T09:20Z n=2',
    'BILL_LOG_EVENT billing_charge_raise_failed first=2026-12-05T08:20Z last=2026-12-05T09:20Z n=2',
    'BILL_LOG_EVENT billing_sweep first=2026-12-05T08:20Z last=2026-12-05T08:20Z n=1',
    'BILL_LOG_FIELD chargesRaised=0 first=2026-12-05T08:20Z last=2026-12-05T08:20Z n=1',
    'BILL_LOG_FIELD configured=true first=2026-12-05T08:20Z last=2026-12-05T08:20Z n=1',
    'BILLING_TEST_REPORT_COMPLETE=true',
  ])
  assert.doesNotMatch(result.stdout, /asha|snss_|6f1c2d4e|checkoutId|example\.com/)
  for (const [service, action] of calls) {
    assert.ok((service === 'rds' && action === 'describe-db-clusters') || (service === 'rds-data' && DATA_API_READ.has(action))
      || (service === 'logs' && action === 'filter-log-events'), `${service} ${action}`)
  }
  const logCalls = calls.filter(([service]) => service === 'logs')
  assert.equal(logCalls.length, 1)
  assert.equal(logCalls[0][logCalls[0].indexOf('--log-group-name') + 1], '/ecs/sea-n-shore-staging/outbox-worker')
  assert.equal(logCalls[0][logCalls[0].indexOf('--start-time') + 1], String(Date.UTC(2026, 11, 3, 15, 0)))
  assert.equal(calls.filter(([, a]) => a === 'begin-transaction').length, 1)
  assert.equal(calls.filter(([, a]) => a === 'rollback-transaction').length, 1)
  const sql = calls.filter(([, a]) => a === 'execute-statement').map((call) => call[call.indexOf('--sql') + 1])
  assert.deepEqual(sql.slice(0, 2), ['SET TRANSACTION READ ONLY', "SET LOCAL statement_timeout = '30s'"])
  assert.equal(sql.length, 2 + 1 + NAMES.length)
  for (const call of calls.filter(([, a]) => a === 'execute-statement')) assert.equal(call[call.indexOf('--transaction-id') + 1], 'tx1')
  assert.equal(calls.filter(([service]) => service !== 'logs').at(-1)[1], 'rollback-transaction')
})

test('worker logs that cannot be read are reported as unavailable, and the report still completes', () => {
  const { result } = runReport(ANSWERS, 'error')
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(result.stderr, '')
  const lines = result.stdout.trim().split('\n')
  assert.deepEqual(lines.slice(-2), ['BILL_LOG unavailable', 'BILLING_TEST_REPORT_COMPLETE=true'])
  const empty = runReport(ANSWERS, [])
  assert.deepEqual(empty.result.stdout.trim().split('\n').slice(-2), ['BILL_LOG none', 'BILLING_TEST_REPORT_COMPLETE=true'])
})

test('log text is masked: emails, ids and long or numbered words never print', () => {
  python(`
assert r.masked_text("Subscription snss_1af5d30f9e not found for asha@example.com") == "Subscription <x> not found for <x>", r.masked_text("Subscription snss_1af5d30f9e not found for asha@example.com")
assert r.masked_text("payment_schedule_date should be after 2026-12-06T10:20:00Z") == "payment_schedule_date should be after 2026-12-06T10:20:00Z"
assert r.masked_text("amount 5.00 exceeds 9876543210") == "amount <x> exceeds <x>"
assert r.masked_text("x-idempotency-key is invalid") == "x-idempotency-key is invalid"
assert r.masked_text("aVeryLongOpaqueTokenWithoutDigitsAtAll") == "<x>"
assert r.masked_text("<script>alert(1)</script>") == "<x>"
assert r.masked_text(None) == "none"
lines = r.log_lines([{"message": "  checkoutId: 'abc'", "timestamp": 1}, {"message": "  email: 'a@b.c'", "timestamp": 1},
                     {"message": "[payment_provider_issue] not json", "timestamp": 1}, {"message": "billing_x {", "timestamp": "1"}])
assert lines == ["BILL_LOG none"], lines
`)
})

test('refuses without the coupon migration, on a failed statement, or on anything but counts; still rolls back', () => {
  const cases = [
    [{ ...ANSWERS, migration: [{ n: 0 }] }, 'migration'],
    [{ ...ANSWERS, payments: 'error' }, 'query'],
    [{ ...ANSWERS, state: [{ not_closed_at_cashfree: 'asha@example.com', open_here: 0, future_charge: 0 }] }, 'content'],
  ]
  for (const [answers, stage] of cases) {
    const { result, calls } = runReport(answers)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, `BILLING_TEST_REPORT=FAIL stage=${stage}\n`)
    assert.equal(result.stderr, '')
    assert.equal(calls.filter(([, a]) => a === 'rollback-transaction').length, 1, stage)
    assert.ok(!result.stdout.includes('asha') && !result.stdout.includes('column x'))
  }
})
