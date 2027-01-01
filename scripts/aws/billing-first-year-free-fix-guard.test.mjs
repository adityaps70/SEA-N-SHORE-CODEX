import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { guardAction } from './guard-value.mjs'

// Owner decision (31 Dec), for one Organization Pro yearly plain purchase approved on 1 Dec 2026: first year free,
// access through 1 December 2027 (+3 days renewal grace), no payment link or invoice, the mandate is not cancelled.
// One database transaction; Cashfree is read with GET only; the only writes are two UPDATEs and two audit rows.
const actionPath = 'scripts/aws/billing-first-year-free-fix-action.txt'
const workflowPath = '.github/workflows/aws-billing-first-year-free-fix.yml'
const hostPath = 'scripts/aws/billing-first-year-free-fix.sh'
const remotePath = 'scripts/aws/billing-first-year-free-fix-remote.py'
const reportPath = 'scripts/aws/billing-unpaid-mandates-report-remote.py'
const testPath = 'scripts/aws/billing-first-year-free-fix-guard.test.mjs'
const read = (path) => readFileSync(path, 'utf8')
const SECRETS = /snss_|cf_sub|asha|example\.com|XXXX1111|client_secret_value|CF_CLIENT_ID_123|11111111-|22222222-|33333333-|44444444-/

const PLAN_LINES = [
  'BILLING_FIRST_YEAR_FREE_FIX plan (reads nothing: no database, no Cashfree, no secret)',
  'FIRST_YEAR_FREE_SELECTOR one Organization Pro yearly plain purchase approved on 1 Dec 2026 (IST): production, no trial, no coupon, no start date, Cashfree charging by itself, no successful charge',
  'FIRST_YEAR_FREE_REQUIRES matches=1 checkout=active cancelled=no paid_through_at=none charges_succeeded=0 access_row=1 (this mandate, this organization) other_current_access=0 cashfree_status=ACTIVE cashfree_next_schedule_date_ist=2027-12-01 cashfree_charges_succeeded=0',
  'FIRST_YEAR_FREE_WOULD_SET checkout.paid_through_at=2027-12-01T00:00:00+05:30 (2027-11-30T18:30Z) checkout.next_charge_at=<Cashfree next_schedule_date>',
  'FIRST_YEAR_FREE_WOULD_SET access.status=active access.period_ends_at=2027-12-04T00:00:00+05:30 (2027-12-03T18:30Z) access.cancel_at_period_end=false: access through 1 Dec 2027 (+3 days renewal grace)',
  'FIRST_YEAR_FREE_WOULD_WRITE audit_rows=2 actor=admin actions=first_year_given_free,access_extended_first_year_free reason="owner decision: first year given free"',
  'FIRST_YEAR_FREE_NEVER cashfree_writes=0 mandate_changes=0 orders=0 invoices=0 payments=0 credit_notes=0 earnings=0',
  'BILLING_FIRST_YEAR_FREE_FIX_PLAN_ONLY_NO_CHANGE',
]

function python(code) {
  const result = spawnSync('python3', ['-I', '-c', `
import importlib.util, json
spec = importlib.util.spec_from_file_location("f", "${remotePath}")
f = importlib.util.module_from_spec(spec)
spec.loader.exec_module(f)
${code}
print("ok")
`], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /ok\n$/)
  return result.stdout
}
const constants = () => JSON.parse(python(`print(json.dumps({k: getattr(f, k) for k in ["CASE_ROW", "ACCESS_ROW", "SUBJECT_LOCK", "UPDATE_CHECKOUT", "UPDATE_ACCESS", "AUDIT_CHECKOUT", "AUDIT_ACCESS", "AUDIT_COUNT", "VERIFY_AFTER", "PAID_THROUGH", "ACCESS_UNTIL", "RENEWAL_GRACE_DAYS"]} | {"CASE_WHERE": f.report.CASE_WHERE, "REPORT_ACCESS_ROW": f.report.ACCESS_ROW}))`).split('\n')[0])

test('the fix is staging-only, exact-head and armed by an owner-merged guard (plan | fix-once <sha>)', () => {
  for (const path of [actionPath, workflowPath, hostPath, remotePath, reportPath]) assert.equal(existsSync(path), true, `${path} must exist`)
  const action = guardAction(read(actionPath))
  assert.ok(['plan', 'fix-once'].includes(action), `Unexpected first-year-free fix action: ${action}`)
  const workflow = read(workflowPath)
  assert.match(workflow, /^name: AWS Billing First Year Free Fix\n/)
  assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
  assert.equal((workflow.match(/GUARD_FILE: scripts\/aws\/billing-first-year-free-fix-action\.txt/g) ?? []).length, 2)
  assert.match(workflow, /environment:\s*staging\n/)
  assert.match(workflow, /^  apply-approval:\n(?:    .*\n)*?    environment: staging-apply\n/m)
  assert.match(workflow, /plan\|discover\) echo "approval=false"/)
  assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
  assert.match(workflow, /node --test scripts\/aws\/billing-first-year-free-fix-guard\.test\.mjs scripts\/aws\/billing-unpaid-mandates-report-guard\.test\.mjs/)
  assert.match(workflow, /export BILLING_FIRST_YEAR_FREE_FIX_EXPECTED_SHA=\{sha\}\n\s+bash scripts\/aws\/billing-first-year-free-fix\.sh/)
  assert.match(workflow, /if \[\[ "\$ACTION" == fix-once \]\]; then\n\s+grep -Eqx 'FIRST_YEAR_FREE_MATCHES n=1'/)
  assert.match(workflow, /grep -Eqx 'FIRST_YEAR_FREE_CASHFREE_AFTER status=ACTIVE next_schedule_date=\[0-9T:\.\+Z -\]\+ unchanged=true charges_succeeded=0'/)
  assert.match(workflow, /grep -qx 'FIX_VERIFIED'/)
  assert.match(workflow, /else\n\s+grep -qx 'BILLING_FIRST_YEAR_FREE_FIX_PLAN_ONLY_NO_CHANGE'/)
  for (const path of [hostPath, remotePath, reportPath, actionPath, testPath, workflowPath]) {
    assert.ok(workflow.split('\njobs:')[0].includes(`- ${path}\n`), `the workflow must trigger on ${path}`)
  }
  assert.match(workflow, /RUNNER_FILES: "[^"]*scripts\/aws\/billing-unpaid-mandates-report-remote\.py[^"]*"/)
  assert.match(read('.github/workflows/aws-infra-ci.yml'), /run: node --test scripts\/aws\/billing-first-year-free-fix-guard\.test\.mjs/)
})

test('the host wrapper: plan reads nothing and exits; fix-once refuses a moved branch; the shared report file is pinned', () => {
  const host = read(hostPath)
  assert.match(host, /plan\)\n(?:\s+#.*\n)*\s+python3 -I scripts\/aws\/billing-first-year-free-fix-remote\.py --plan 2>\/dev\/null\n\s+exit 0/)
  assert.match(host, /fix-once\)\n(?:\s+#.*\n)*\s+\[\[ "\$\(bash scripts\/aws\/branch-head\.sh refs\/heads\/feat\/aws-native-phase-0-1 \| cut -f1\)" == "\$BILLING_FIRST_YEAR_FREE_FIX_EXPECTED_SHA" \]\]/)
  assert.match(host, /^python3 -I scripts\/aws\/billing-first-year-free-fix-remote\.py fix-once 2>\/dev\/null$/m)
  assert.ok(host.indexOf('--plan') < host.indexOf('branch-head.sh'))
  assert.match(host, /git diff --quiet HEAD -- \\\n(?:\s+\S+ \\\n)*\s+scripts\/aws\/billing-unpaid-mandates-report-remote\.py \\\n/)
  assert.match(host, /^EXPECTED_ACCOUNT="310356785722"$/m)
  const calls = [...host.matchAll(/\baws ([a-z0-9]+) ([a-z-]+)/g)].map((m) => `${m[1]} ${m[2]}`)
  assert.deepEqual([...new Set(calls)], ['sts get-caller-identity'])
})

test('plan prints what would change and reads nothing at all (no AWS call, no network)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'first-year-free-plan-'))
  writeFileSync(join(dir, 'aws'), `#!/bin/sh\necho "$@" >> "${join(dir, 'calls.log')}"\nexit 1\n`)
  chmodSync(join(dir, 'aws'), 0o755)
  const result = spawnSync('python3', ['-I', remotePath, '--plan'], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, HTTPS_PROXY: 'http://192.0.2.1:9' }, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  assert.deepEqual(result.stdout.trim().split('\n'), PLAN_LINES)
  assert.equal(existsSync(join(dir, 'calls.log')), false, 'plan made an AWS call')
})

test('the dates: paid through 1 Dec 2027 (IST start of day); access = paid through + RENEWAL_GRACE_DAYS, as plans.ts autoRenewAccessUntil', () => {
  const c = constants()
  assert.equal(c.PAID_THROUGH, '2027-12-01T00:00:00+05:30')
  assert.equal(c.ACCESS_UNTIL, '2027-12-04T00:00:00+05:30')
  const plans = read('src/features/billing/plans.ts')
  const grace = Number(/^export const RENEWAL_GRACE_DAYS = (\d+)$/m.exec(plans)[1])
  assert.equal(c.RENEWAL_GRACE_DAYS, grace)
  assert.match(plans, /export function autoRenewAccessUntil\(paidThrough: Date\) \{\n\s+return addDays\(paidThrough, RENEWAL_GRACE_DAYS\)\n\}/)
  assert.equal(Date.parse(c.ACCESS_UNTIL) - Date.parse(c.PAID_THROUGH), grace * 24 * 60 * 60 * 1000)
})

test('the selector is the report\'s case selector, read under row locks and the ledger\'s own subject lock', () => {
  const c = constants()
  assert.ok(c.CASE_ROW.endsWith(`from public.subscription_checkouts c where ${c.CASE_WHERE} for update of c`))
  assert.ok(c.VERIFY_AFTER.endsWith(`from public.subscription_checkouts c where ${c.CASE_WHERE}`))
  assert.match(c.CASE_WHERE, /^c\.provider_environment = 'production' and c\.plan_code = 'organization_pro' and c\.billing_interval = 'year' and \(c\.activated_at at time zone 'Asia\/Kolkata'\)::date = date '2026-12-01' and c\.status in \('active', 'on_hold', 'paused'\) and c\.trial_until is null/)
  assert.match(c.CASE_WHERE, /not exists \(select 1 from public\.subscription_payments s where s\.checkout_id = c\.id and s\.payment_type = 'CHARGE' and s\.status = 'success'\)$/)
  assert.ok(c.ACCESS_ROW.endsWith("from public.account_subscriptions a where a.billing_provider = 'cashfree' and a.provider_subscription_id = cast(:ref as text) for update of a"))
  // subscription-store.ts lockSubject: pg_advisory_xact_lock(hashtextextended('billing:company:<id>', 0)).
  assert.match(read('src/features/billing/subscription-store.ts'), /pg_advisory_xact_lock\(hashtextextended\(\$1::text, 0\)\)`, \[`billing:\$\{subjectKey\(subject\)\}`\]/)
  assert.equal(c.SUBJECT_LOCK, "select pg_advisory_xact_lock(hashtextextended('billing:company:' || cast(:company as text), 0))")
})

test('the only writes: one checkout UPDATE, one access UPDATE, two audit INSERTs; nothing else, ever', () => {
  const c = constants()
  const remote = read(remotePath)
  assert.equal(c.UPDATE_CHECKOUT, "update public.subscription_checkouts set paid_through_at = timestamptz '2027-12-01T00:00:00+05:30', next_charge_at = cast(:next as timestamptz), updated_at = now() where id = cast(:checkout as uuid) and status = 'active' and cancelled_at is null and paid_through_at is null")
  assert.equal(c.UPDATE_ACCESS, "update public.account_subscriptions set status = 'active', current_period_ends_at = timestamptz '2027-12-04T00:00:00+05:30', cancel_at_period_end = false, updated_at = now() where id = cast(:access as uuid) and billing_provider = 'cashfree' and provider_subscription_id = cast(:ref as text)")
  for (const audit of [c.AUDIT_CHECKOUT, c.AUDIT_ACCESS]) {
    assert.match(audit, /^insert into public\.payment_audit_events \(actor_type, actor_profile_id, subject_type, subject_id, action, from_status, to_status, amount_minor, currency, provider, provider_reference, details\) values \('admin', null, /)
    assert.ok(audit.includes("'reason', 'owner decision: first year given free', 'source', 'data_fix'"))
  }
  assert.ok(c.AUDIT_CHECKOUT.includes("'subscription_checkout', cast(:checkout as text), 'first_year_given_free', 'active', 'active'"))
  assert.ok(c.AUDIT_ACCESS.includes("'account_subscription', cast(:access as text), 'access_extended_first_year_free', cast(:previous_status as text), 'active'"))
  // In the whole file: exactly these write statements, no other table, no delete.
  assert.deepEqual([...remote.matchAll(/\b(insert into|update|delete from) public\.([a-z_]+)/gi)].map((m) => `${m[1].toLowerCase()} ${m[2]}`),
    ['update subscription_checkouts', 'update account_subscriptions', 'insert into payment_audit_events'])
  assert.doesNotMatch(remote, /\b(delete|truncate|alter|drop|create|grant)\s+(from|table|index|public)/i)
  assert.doesNotMatch(remote, /subscription_payments\s+set|insert into public\.(subscription_payments|seller_earnings|course_orders|event_payment_orders|invoices|credit_notes)/i)
  assert.match(remote, /assert sql in WRITES, "only the four approved writes"/)
  assert.match(remote, /^WRITES = \(UPDATE_CHECKOUT, UPDATE_ACCESS, AUDIT_CHECKOUT, AUDIT_ACCESS\)$/m)
  // Values travel as Data API parameters: no SQL built from row values.
  for (const statement of [c.UPDATE_CHECKOUT, c.UPDATE_ACCESS, c.AUDIT_CHECKOUT, c.AUDIT_ACCESS, c.ACCESS_ROW, c.AUDIT_COUNT, c.SUBJECT_LOCK]) {
    assert.doesNotMatch(statement, /\{|\}|;|--/)
  }
})

test('Cashfree: GET only, through the report; this file has no HTTP of its own and never touches the mandate', () => {
  const remote = read(remotePath)
  assert.doesNotMatch(remote, /urllib|http\.client|requests|https?:\/\/|curl|"POST"|"PATCH"|"PUT"|"DELETE"|\/manage|\/subscriptions\/pay|secretsmanager/)
  assert.equal((remote.match(/report\.cashfree_get\(/g) ?? []).length, 2)
  assert.match(remote, /^REPORT_PATH = "scripts\/aws\/billing-unpaid-mandates-report-remote\.py"$/m)
  const calls = [...remote.matchAll(/aws\("([a-z0-9-]+)", "([a-z0-9-]+)"/g)].map((m) => `${m[1]} ${m[2]}`)
  assert.deepEqual([...new Set(calls)].sort(), ['rds-data begin-transaction', 'rds-data commit-transaction', 'rds-data execute-statement', 'rds-data rollback-transaction'])
  assert.equal(calls.filter((c) => c === 'rds-data commit-transaction').length, 1)
  assert.doesNotMatch(remote, /sys\.stderr|file=/, 'nothing is ever written to stderr')
})

// ---- Behaviour, with the Data API and Cashfree faked inside Python ----

const CHECKOUT = '11111111-1111-4111-8111-111111111111'
const COMPANY = '22222222-2222-4222-8222-222222222222'
const ACCESS = '33333333-3333-4333-8333-333333333333'
const OTHER_COMPANY = '44444444-4444-4444-8444-444444444444'
const REF = 'snss_case_1'
const caseRow = (patch = {}) => ({ checkout: CHECKOUT, company: COMPANY, ref: REF, env: 'production', status: 'active', not_cancelled: true, paise: '1499900', paid_through_at: 'none', next_charge_at: '2027-12-01T04:30Z', paid_through_is_target: false, ...patch })
const accessRow = (patch = {}) => ({ access: ACCESS, company: COMPANY, plan: 'organization_pro', status: 'active', cancel_at_end: false, ends_at: '2027-01-03T18:30Z', ends_is_target: false, ends_before_target: true, other_current: 0, ...patch })
const VERIFIED = { paid_through_is_target: true, paid_through_at: '2027-11-30T18:30Z', next_charge_at: '2027-12-01T04:30Z', status: 'active', access_status: 'active', access_is_target: true, access_ends_at: '2027-12-03T18:30Z', cancel_at_end: false }
const cfSubscription = (patch = {}) => ({ subscription_id: REF, cf_subscription_id: 'cf_sub_9', subscription_status: 'ACTIVE', next_schedule_date: '2027-12-01T10:00:00+05:30', customer_details: { customer_email: 'asha@example.com' }, authorization_details: { payment_method: { card: { card_number: 'XXXX1111' } } }, ...patch })
const CF_PAYMENTS = [{ cf_payment_id: 'cf_pay_1', payment_type: 'AUTH', payment_status: 'SUCCESS', payment_amount: 1 }]

const scenario = (patch = {}) => ({
  case: [caseRow()], access: [accessRow()], audits: [0, 2], verify_tx: [VERIFIED], verify_after: [VERIFIED],
  writes: [1, 1, 1, 1], keys: true,
  cashfree: [{ sub: cfSubscription(), payments: CF_PAYMENTS }, { sub: cfSubscription(), payments: CF_PAYMENTS }],
  ...patch,
})

function runFix(s) {
  const out = python(`
import io, contextlib
s = json.loads(${JSON.stringify(JSON.stringify(s))})
calls, cf_calls = [], []
state = {"tx": 0, "audit": 0, "cf": 0}
def fake_aws(service, action, *args):
    args = [str(a) for a in args]
    sql = args[args.index("--sql") + 1] if "--sql" in args else None
    params = json.loads(args[args.index("--parameters") + 1]) if "--parameters" in args else None
    tx = args[args.index("--transaction-id") + 1] if "--transaction-id" in args else None
    calls.append({"call": f"{service} {action}", "sql": sql, "tx": tx, "params": params})
    if (service, action) == ("rds", "describe-db-clusters"):
        return {"DBClusters": [{"DBClusterArn": "arn:cluster", "MasterUserSecret": {"SecretArn": "arn:secret"}}]}
    if action == "begin-transaction":
        state["tx"] += 1
        return {"transactionId": f"tx{state['tx']}"}
    if action in ("commit-transaction", "rollback-transaction"):
        return {}
    if action != "execute-statement":
        return None
    if sql.startswith("SET ") or sql.startswith("select pg_advisory_xact_lock("):
        return {}
    if sql == f.CASE_ROW:
        rows = s["case"]
    elif sql == f.ACCESS_ROW:
        rows = s["access"]
    elif sql == f.AUDIT_COUNT:
        rows = [{"n": s["audits"][min(state["audit"], 1)]}]
        state["audit"] += 1
    elif sql == f.VERIFY_AFTER:
        rows = s["verify_tx"] if tx == "tx1" else s["verify_after"]
    elif sql in f.WRITES:
        return {"numberOfRecordsUpdated": s["writes"][f.WRITES.index(sql)]}
    else:
        raise SystemExit("unexpected SQL: " + sql)
    return {"formattedRecords": json.dumps(rows)}
def fake_get(keys, ref, suffix=""):
    cf_calls.append(suffix)
    answer = s["cashfree"][min(state["cf"], len(s["cashfree"]) - 1)]
    if suffix == "/payments":
        state["cf"] += 1
        return (200, {"data": answer["payments"]}) if answer["payments"] is not None else (404, None)
    return (200, answer["sub"]) if answer["sub"] is not None else (500, None)
f.aws = fake_aws
f.report.aws = fake_aws
f.report.cashfree_get = fake_get
f.report.cashfree_keys = lambda: {"environment": "production", "client_id": "CF_CLIENT_ID_123", "client_secret": "client_secret_value"} if s["keys"] else None
buffer = io.StringIO()
with contextlib.redirect_stdout(buffer):
    code = f.main(["x", "fix-once"])
print(json.dumps({"code": code, "lines": buffer.getvalue().strip().split("\\n"), "calls": calls, "cf": cf_calls}))
`)
  const parsed = JSON.parse(out.split('\n')[0])
  const executed = parsed.calls.filter((c) => c.call === 'rds-data execute-statement')
  return { ...parsed, writes: executed.filter((c) => /^(update|insert) /.test(c.sql)), commits: parsed.calls.filter((c) => c.call === 'rds-data commit-transaction').length, rollbacks: parsed.calls.filter((c) => c.call === 'rds-data rollback-transaction').length }
}

test('fix-once: exactly one checkout in the expected state -> four writes in one transaction, committed once, then FIX_VERIFIED', () => {
  const run = runFix(scenario())
  assert.equal(run.code, 0, run.lines.join('\n'))
  assert.deepEqual(run.lines, [
    'BILLING_FIRST_YEAR_FREE_FIX fix-once (labels, dates and counts only)',
    'FIRST_YEAR_FREE_MATCHES n=1',
    'FIRST_YEAR_FREE_BEFORE checkout=active paid_through_at=none next_charge_at=2027-12-01T04:30Z access_status=active access_ends_at=2027-01-03T18:30Z cancel_at_period_end=false cashfree_status=ACTIVE cashfree_next_schedule_date=2027-12-01T10:00:00+05:30 cashfree_next_schedule_date_ist=2027-12-01 cashfree_charges_succeeded=0',
    'FIRST_YEAR_FREE_CHANGED checkouts=1 access_rows=1 audit_rows=2 cashfree_writes=0',
    'FIRST_YEAR_FREE_AFTER paid_through_at=2027-11-30T18:30Z next_charge_at=2027-12-01T04:30Z access_status=active access_ends_at=2027-12-03T18:30Z cancel_at_period_end=false: access through 1 Dec 2027 (+3 days renewal grace)',
    'FIRST_YEAR_FREE_CASHFREE_AFTER status=ACTIVE next_schedule_date=2027-12-01T10:00:00+05:30 unchanged=true charges_succeeded=0',
    'FIX_VERIFIED',
  ])
  assert.doesNotMatch(run.lines.join('\n'), SECRETS)
  const c = constants()
  assert.deepEqual(run.writes.map((w) => w.sql), [c.UPDATE_CHECKOUT, c.UPDATE_ACCESS, c.AUDIT_CHECKOUT, c.AUDIT_ACCESS])
  assert.ok(run.writes.every((w) => w.tx === 'tx1'), 'every write in the one transaction')
  const values = (w) => Object.fromEntries(w.params.map((p) => [p.name, p.value.stringValue]))
  assert.deepEqual(values(run.writes[0]), { checkout: CHECKOUT, next: '2027-12-01T04:30:00Z' })
  assert.deepEqual(values(run.writes[1]), { access: ACCESS, ref: REF })
  assert.deepEqual(values(run.writes[2]), { checkout: CHECKOUT, paise: '1499900', ref: REF, company: COMPANY, next: '2027-12-01T04:30:00Z', previous_next: '2027-12-01T04:30Z' })
  assert.deepEqual(values(run.writes[3]), { access: ACCESS, previous_status: 'active', ref: REF, company: COMPANY, previous_ends: '2027-01-03T18:30Z' })
  assert.equal(run.commits, 1)
  // Order: global lock, case, subject lock, case again, access, writes, check, commit; then a READ ONLY re-read.
  const sql = run.calls.filter((x) => x.call === 'rds-data execute-statement').map((x) => x.sql)
  assert.equal(sql[0], "SET LOCAL statement_timeout = '30s'")
  assert.equal(sql[1], "select pg_advisory_xact_lock(hashtext('sea-n-shore-billing-first-year-free-fix')::bigint)")
  assert.deepEqual(sql.slice(2, 6), [c.CASE_ROW, c.SUBJECT_LOCK, c.CASE_ROW, c.ACCESS_ROW])
  const commitAt = run.calls.findIndex((x) => x.call === 'rds-data commit-transaction')
  const afterCommit = run.calls.slice(commitAt + 1).filter((x) => x.call === 'rds-data execute-statement').map((x) => x.sql)
  assert.deepEqual(afterCommit, ['SET TRANSACTION READ ONLY', "SET LOCAL statement_timeout = '30s'", c.VERIFY_AFTER])
  // Cashfree read before (subscription + payments) and after (subscription + payments): GET only.
  assert.deepEqual(run.cf, ['', '/payments', '', '/payments'])
})

test('fix-once refuses, writes nothing, never commits and always rolls back on any unexpected pre-state', () => {
  const cases = [
    [{ case: [] }, 'matches_0'],
    [{ case: [caseRow(), caseRow()] }, 'matches_2'],
    [{ keys: false }, 'cashfree_keys'],
    [{ case: [caseRow({ status: 'on_hold' })] }, 'checkout_not_active'],
    [{ case: [caseRow({ not_cancelled: false })] }, 'checkout_cancelled'],
    [{ case: [caseRow({ env: 'sandbox' })] }, 'environment_mismatch'],
    [{ case: [caseRow({ company: null })] }, 'not_an_organization'],
    [{ access: [] }, 'access_rows_0'],
    [{ access: [accessRow({ company: OTHER_COMPANY })] }, 'access_row_mismatch'],
    [{ access: [accessRow({ status: 'cancelled' })] }, 'access_status'],
    [{ access: [accessRow({ other_current: 1 })] }, 'other_current_access'],
    [{ cashfree: [{ sub: cfSubscription({ subscription_status: 'ON_HOLD' }), payments: CF_PAYMENTS }] }, 'cashfree_not_active'],
    [{ cashfree: [{ sub: cfSubscription({ subscription_status: 'CANCELLED' }), payments: CF_PAYMENTS }] }, 'cashfree_not_active'],
    [{ cashfree: [{ sub: cfSubscription({ next_schedule_date: '2027-12-02T10:00:00+05:30' }), payments: CF_PAYMENTS }] }, 'cashfree_next_schedule_date'],
    [{ cashfree: [{ sub: cfSubscription({ next_schedule_date: '2027-01-08' }), payments: CF_PAYMENTS }] }, 'cashfree_next_schedule_date'],
    [{ cashfree: [{ sub: cfSubscription({ subscription_id: 'snss_other' }), payments: CF_PAYMENTS }] }, 'cashfree_other_mandate'],
    [{ cashfree: [{ sub: null, payments: CF_PAYMENTS }] }, 'cashfree_unreadable'],
    [{ cashfree: [{ sub: cfSubscription(), payments: null }] }, 'cashfree_payments_unreadable'],
    [{ cashfree: [{ sub: cfSubscription(), payments: [...CF_PAYMENTS, { payment_type: 'CHARGE', payment_status: 'SUCCESS', payment_amount: 14999 }] }] }, 'cashfree_charge_succeeded'],
    [{ case: [caseRow({ paid_through_at: '2027-01-01T00:00Z' })] }, 'paid_through_already_set'],
    [{ access: [accessRow({ ends_before_target: false, ends_at: 'none' })] }, 'access_already_longer'],
    [{ audits: [1, 3] }, 'audit_rows_exist'],
  ]
  for (const [patch, reason] of cases) {
    const run = runFix(scenario(patch))
    assert.equal(run.code, 1, reason)
    assert.equal(run.lines.at(-1), `BILLING_FIRST_YEAR_FREE_FIX=REFUSED reason=${reason} (rolled back; nothing changed)`, run.lines.join('\n'))
    assert.deepEqual(run.writes, [], `${reason}: no write`)
    assert.equal(run.commits, 0, `${reason}: no commit`)
    assert.equal(run.rollbacks, reason === 'cashfree_keys' ? 0 : 1, `${reason}: rolled back`)
    assert.doesNotMatch(run.lines.join('\n'), SECRETS)
  }
})

test('a write that does not change exactly one row, or a failed check before commit, rolls everything back', () => {
  for (const [patch, reason] of [[{ writes: [1, 0, 1, 1] }, 'write_count'], [{ writes: [2, 1, 1, 1] }, 'write_count'],
    [{ verify_tx: [{ ...VERIFIED, access_is_target: false }] }, 'check_before_commit'], [{ audits: [0, 1] }, 'check_before_commit']]) {
    const run = runFix(scenario(patch))
    assert.equal(run.code, 1)
    assert.equal(run.lines.at(-1), `BILLING_FIRST_YEAR_FREE_FIX=REFUSED reason=${reason} (rolled back; nothing changed)`)
    assert.equal(run.commits, 0)
    assert.equal(run.rollbacks, 1)
  }
})

test('a repeat run after a successful one changes nothing and verifies; a changed mandate at Cashfree is reported', () => {
  const again = runFix(scenario({ case: [caseRow({ paid_through_at: '2027-11-30T18:30Z', paid_through_is_target: true })], access: [accessRow({ ends_at: '2027-12-03T18:30Z', ends_is_target: true, ends_before_target: false })] }))
  assert.equal(again.code, 0, again.lines.join('\n'))
  assert.ok(again.lines.includes('FIX_ALREADY_APPLIED'))
  assert.equal(again.lines.at(-1), 'FIX_VERIFIED')
  assert.deepEqual(again.writes, [])
  assert.equal(again.commits, 0)
  const moved = runFix(scenario({ cashfree: [{ sub: cfSubscription(), payments: CF_PAYMENTS }, { sub: cfSubscription({ next_schedule_date: '2027-12-02T10:00:00+05:30' }), payments: CF_PAYMENTS }] }))
  assert.equal(moved.code, 1)
  assert.equal(moved.commits, 1)
  assert.equal(moved.lines.at(-1), 'BILLING_FIRST_YEAR_FREE_FIX=NOT_VERIFIED reason=cashfree_changed')
  assert.ok(!moved.lines.includes('FIX_VERIFIED'))
  const lost = runFix(scenario({ verify_after: [{ ...VERIFIED, access_status: 'expired' }] }))
  assert.equal(lost.lines.at(-1), 'BILLING_FIRST_YEAR_FREE_FIX=NOT_VERIFIED reason=not_verified')
})
