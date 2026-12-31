// Cashfree SANDBOX subscriptions schedule test: the pure parts (URLs, ids, dates, request bodies, summary table).
// No package imports, so the guard test (scripts/aws/cashfree-sandbox-subscriptions.test.mjs) can load this file on a
// runner without node_modules.
//
// Why (31 Dec): a yearly plain purchase approved 1 Dec showed its first charge a year later, with only the ₹1
// authorization taken. Our client sends no subscription_first_charge_time for a plain purchase. These tests ask
// Cashfree's sandbox what it schedules with no first charge date, with the earliest date it allows, with a date a
// month away, and when the approval comes after the date sent.

/** The only Cashfree host this test talks to. Production hosts are also unresolvable on the runner. */
export const SANDBOX_ORIGIN = 'https://sandbox.cashfree.com'
export const SANDBOX_BASE = `${SANDBOX_ORIGIN}/pg`
/** The same pinned version as src/features/payments/cashfree.ts. */
export const API_VERSION = '2026-01-01'
export const PRODUCTION_HOSTS = ['api.cashfree.com', 'payments.cashfree.com', 'payout-api.cashfree.com']

export const METHODS = ['card', 'upi', 'enach']
export const TESTS = [1, 2, 3, 4]

/** One yearly PERIODIC plan, like a yearly plan_prices row (₹100, under every mandate limit). */
export const PLAN = { plan_id: 'sbx-fcd-yearly-100', plan_name: 'Sandbox FCD test yearly', amount: 100 }

/** Clearly fake customer: placeholder name, example.com address, Cashfree's documented test phone. */
export const CUSTOMER = { customer_name: 'Sandbox Tester', customer_email: 'sandbox-subscriber@example.com', customer_phone: '9999999999' }

/** Cashfree's documented sandbox test methods (docs: payments/online/resources/sandbox-environment). */
export const SANDBOX_UPI = 'testsuccess@gocash'
export const SANDBOX_CARD = { number: '4706131211212123', expiry: '03/28', cvv: '123', name: 'Test' }
export const SANDBOX_OTP = '111000'
/** Cashfree's sandbox test bank account (TPV netbanking test values) and test bank (TEST Bank, code 3333 / TESTR). */
export const SANDBOX_BANK = { holder: 'Sandbox Tester', accountNumber: '1111222233', ifsc: 'TEST0001234', accountType: 'SAVINGS', bankName: 'TEST Bank' }

/** Test 4: the first charge dates tried, nearest first (minutes from now). */
export const LATE_APPROVAL_OFFSETS_MIN = [60, 180, 360, 720, 1500]

/**
 * Test 4's candidates, nearest first: now+1h, … and 00:05 IST of the next day. Sandbox run of 31 Dec (15:06 IST):
 * now+1h was refused with "First charge date cannot be before : 2027-01-01", i.e. the next day's date.
 */
export function lateApprovalCandidates(now) {
  const ist = new Date(now.getTime() + IST_MS)
  const nextIstDay = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1, 0, 5) - IST_MS)
  const list = [...LATE_APPROVAL_OFFSETS_MIN.map((m) => addMinutes(now, m)), nextIstDay]
  return [...new Map(list.sort((a, b) => a - b).map((d) => [d.getTime(), d])).values()]
}

/** Every Cashfree call goes through this: only https://sandbox.cashfree.com/pg/... is ever built. */
export function sandboxUrl(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('refusing a Cashfree path that does not start with /')
  const url = new URL(`${SANDBOX_BASE}${path}`)
  if (url.origin !== SANDBOX_ORIGIN || !url.pathname.startsWith('/pg/')) throw new Error('refusing a non-sandbox Cashfree URL')
  if (PRODUCTION_HOSTS.includes(url.hostname)) throw new Error('refusing a Cashfree production host')
  return url.toString()
}

/** Our own sandbox subscription ids: sbxfcd-<run>-<method>-t<test>. Nothing else is ever read, approved or simulated. */
const IST_MS = 330 * 60_000

export const SUBSCRIPTION_ID = /^sbxfcd-[0-9]{1,20}-(card|upi|enach)-t[1-4]$/

export function subscriptionId(run, method, test) {
  const id = `sbxfcd-${run}-${method}-t${test}`
  if (!SUBSCRIPTION_ID.test(id)) throw new Error('bad subscription id')
  return id
}

export function parseId(id) {
  const match = /^sbxfcd-([0-9]+)-(card|upi|enach)-t([1-4])$/.exec(id)
  return match ? { run: match[1], method: match[2], test: Number(match[3]) } : null
}

/**
 * The ids for a later run: a comma/space separated list of our ids, or "run:<id>" for all twelve of a create run
 * (filtered by methods/tests). Anything that is not one of our ids is refused.
 */
export function parseIds(input, { methods = METHODS, tests = TESTS } = {}) {
  const ids = []
  for (const part of String(input ?? '').split(/[\s,]+/).filter(Boolean)) {
    const run = /^run:([0-9]{1,20})$/.exec(part)
    if (run) {
      for (const method of methods) for (const test of tests) ids.push(subscriptionId(run[1], method, test))
      continue
    }
    if (!SUBSCRIPTION_ID.test(part)) throw new Error(`not one of this test's sandbox ids: ${part.slice(0, 40)}`)
    ids.push(part)
  }
  return [...new Set(ids)]
}

export function parseList(input, allowed) {
  const values = String(input ?? '').split(/[\s,]+/).filter(Boolean).map((v) => v.toLowerCase())
  const picked = values.length ? values : allowed.map(String)
  for (const value of picked) if (!allowed.map(String).includes(value)) throw new Error(`unknown value: ${value.slice(0, 20)}`)
  return picked
}

/** Cashfree ISO 8601 time in UTC, whole seconds (the same as cashfreeTime in cashfree-subscriptions.ts). */
export function cashfreeTime(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}


/** "2026-12-31 14:05 IST" */
export function istLabel(date) {
  if (!date) return ''
  const d = new Date(new Date(date).getTime() + IST_MS)
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} IST`
}

export function istHour(date) {
  return new Date(date.getTime() + IST_MS).getUTCHours()
}

/** Cashfree's nearest possible debit: card and UPI T+1 (T+2 from 9 PM IST), eNACH T+4. */
export function nearestDebitDays(method, date) {
  if (method === 'enach') return 4
  return istHour(date) >= 21 ? 2 : 1
}

export function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60_000)
}

/** One calendar month later (31 Dec -> 31 Jan; 31 Jan -> 3 Mar, as JavaScript rolls over). */
export function addOneMonth(date) {
  const next = new Date(date.getTime())
  next.setUTCMonth(next.getUTCMonth() + 1)
  return next
}

/**
 * The first charge date each test sends (null = none, today's plain purchase).
 *  1: none.  2: the proposed fix, Cashfree's nearest debit for the method.  3: one month away (a trial).
 *  4: handled by the caller (LATE_APPROVAL_OFFSETS_MIN, nearest Cashfree accepts).
 */
export function firstChargeFor(test, method, now) {
  if (test === 1) return null
  if (test === 2) return addMinutes(now, nearestDebitDays(method, now) * 24 * 60)
  if (test === 3) return addOneMonth(now)
  throw new Error('test 4 picks its date by trying')
}

/**
 * The create-subscription body. Test 1 is exactly what our client sends for a plain purchase today: no
 * subscription_first_charge_time and no authorization_amount. Tests 2-4 add the ₹1 refundable authorization, as our
 * client does whenever it sends a first charge date.
 */
export function createBody({ id, method, test, firstChargeAt, returnUrl, bank = false, inlinePlan = false }) {
  const authorization = { payment_methods: [method] }
  if (test !== 1) Object.assign(authorization, { authorization_amount: 1, authorization_amount_refund: true })
  return {
    subscription_id: id,
    customer_details: {
      ...CUSTOMER,
      ...(bank
        ? {
            customer_bank_account_holder_name: SANDBOX_BANK.holder,
            customer_bank_account_number: SANDBOX_BANK.accountNumber,
            customer_bank_ifsc: SANDBOX_BANK.ifsc,
            customer_bank_account_type: SANDBOX_BANK.accountType,
          }
        : {}),
    },
    // The plan by id; or, when POST /plans was refused, the same yearly plan inline (Cashfree creates it with the mandate).
    plan_details: inlinePlan ? INLINE_PLAN : { plan_id: PLAN.plan_id },
    authorization_details: authorization,
    subscription_meta: { return_url: returnUrl, notification_channel: ['EMAIL', 'SMS'] },
    ...(firstChargeAt ? { subscription_first_charge_time: cashfreeTime(firstChargeAt) } : {}),
    subscription_note: `Sandbox first charge date test ${test}`,
    subscription_tags: { sandbox_test: `t${test}-${method}` },
  }
}

export const PLAN_BODY = {
  plan_id: PLAN.plan_id,
  plan_name: PLAN.plan_name,
  plan_type: 'PERIODIC',
  plan_currency: 'INR',
  plan_recurring_amount: PLAN.amount,
  plan_max_amount: PLAN.amount,
  plan_intervals: 1,
  plan_interval_type: 'YEAR',
  plan_note: 'Sandbox only: first charge date test',
}

export const INLINE_PLAN = {
  plan_name: PLAN.plan_name,
  plan_type: 'PERIODIC',
  plan_currency: 'INR',
  plan_amount: PLAN.amount,
  plan_max_amount: PLAN.amount,
  plan_intervals: 1,
  plan_interval_type: 'YEAR',
}

/** Cashfree's answer while the Subscriptions product is not switched on for the account ("Profile is inactive."). */
export function isProfileInactive(body) {
  return /profile_inactive|profile is inactive/i.test(`${body?.code ?? ''} ${body?.message ?? ''}`)
}

function rec(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function str(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 80) : null
}

/** Only schedule and status fields: no customer details, no session ids. */
export function pickSubscription(body) {
  const b = rec(body)
  const auth = rec(b.authorization_details)
  const method = auth.payment_group ?? (typeof auth.payment_method === 'string' ? auth.payment_method : Object.keys(rec(auth.payment_method))[0])
  return {
    status: str(b.subscription_status),
    first_charge_time: str(b.subscription_first_charge_time),
    next_schedule_date: str(b.next_schedule_date),
    authorization: {
      amount: str(auth.authorization_amount),
      refund: auth.authorization_amount_refund === undefined ? null : Boolean(auth.authorization_amount_refund),
      status: str(auth.authorization_status),
      time: str(auth.authorization_time),
      method: str(method),
    },
  }
}

export function pickPayments(body) {
  const list = Array.isArray(body) ? body : Array.isArray(rec(body).data) ? rec(body).data : []
  return list.map((p) => {
    const payment = rec(p)
    return {
      payment_id: str(payment.payment_id),
      cf_payment_id: str(payment.cf_payment_id),
      type: str(payment.payment_type),
      status: str(payment.payment_status),
      amount: str(payment.payment_amount),
      scheduled: str(payment.payment_schedule_date),
      initiated: str(payment.payment_initiated_date),
      remarks: str(payment.payment_remarks),
      failure: str(rec(payment.failure_details).failure_reason),
    }
  })
}

export function paymentsLine(payments) {
  if (payments === null || payments === undefined) return 'not read'
  if (!payments.length) return 'none'
  return payments.map((p) => [p.type, p.amount, p.status, p.scheduled ? `on ${p.scheduled.slice(0, 10)}` : ''].filter(Boolean).join(' ')).join('; ')
}

function authLine(r) {
  const a = r.subscription?.authorization
  if (!a) return ''
  const amount = a.amount === null ? 'no amount' : `₹${a.amount}`
  const refund = a.refund === null ? '' : a.refund ? ', refund' : ', no refund'
  return `${amount}${refund}${a.status ? ` (${a.status})` : ''}${a.method ? ` ${a.method}` : ''}`
}

const cell = (value) => String(value ?? '').replace(/\|/g, '/').replace(/\n/g, ' ')

/** The job summary table: method × test. */
export function summaryTable(results) {
  const lines = [
    '| Method | Test | Id | First charge sent | Create accepted? | Approved (IST) | Authorization | first_charge_time | next_schedule_date | Status | Payments | Note |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  for (const r of results) {
    lines.push(`| ${[
      r.method, `t${r.test}`, r.id, r.fcdSent ? `${r.fcdSent} (${istLabel(r.fcdSent)})` : 'none',
      r.accepted === null || r.accepted === undefined ? '' : r.accepted ? 'yes' : `no: ${r.refusal ?? ''}`,
      r.approvedAt ? istLabel(r.approvedAt) : r.approval ?? '',
      authLine(r), r.subscription?.first_charge_time ?? '', r.subscription?.next_schedule_date ?? '', r.subscription?.status ?? '',
      paymentsLine(r.payments), r.note ?? '',
    ].map(cell).join(' | ')} |`)
  }
  return lines.join('\n')
}
