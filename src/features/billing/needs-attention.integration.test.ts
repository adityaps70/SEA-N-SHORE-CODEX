import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Admin › Billing › "Needs attention" (owner, 31 Dec) against the real schema (PGlite, every migration): each case is
 * found (and its near misses are not) from the billing tables and the audit rows as they are; "Mark as checked" writes
 * one payment_audit_events row and nothing else; listing and marking never change a billing table. Placeholder data.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { createNeedsAttentionRepository, recordNeedsAttentionChecked } = await import('./needs-attention-repository')
const { insertCheckout, mapPlanPrice } = await import('./subscription-store')

type Tx = { query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<{ rows: T[] }> }
const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
  db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) as never[] }) }))

const NOW = new Date('2027-01-20T00:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString()
const daysAhead = (days: number) => new Date(NOW.getTime() + days * DAY).toISOString()

let monthly: ReturnType<typeof mapPlanPrice>
let organizationMonthly: ReturnType<typeof mapPlanPrice>
let admin = ''
let member = ''
let company = ''
const ids: Record<string, string> = {}
const payments: Record<string, string> = {}

const repository = () => createNeedsAttentionRepository({ query: (text, values) => db.query(text, values) })

async function newProfile(name: string) {
  const [row] = await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), $1::text) returning id`, [name])
  return String(row!.id)
}

type Seed = {
  subject?: { kind: 'profile'; profileId: string } | { kind: 'company'; companyId: string }
  status: string
  providerStatus?: string | null
  paymentMethod?: string | null
  nextChargeAt?: string | null
  paidThroughAt?: string | null
  startsAt?: string | null
  coupon?: { amountMinor: number; payments: number }
  firstChargeTimeSent?: string
  /** Approved once (activated_at set); defaults to the status being active, on hold or paused. */
  activated?: boolean
  cancelledAt?: string
}

async function seedCheckout(name: string, seed: Seed) {
  const id = crypto.randomUUID()
  const subject = seed.subject ?? { kind: 'profile' as const, profileId: member }
  await inTx((tx) => insertCheckout(tx as never, {
    id, subject, createdBy: member, price: subject.kind === 'company' ? organizationMonthly : monthly, environment: 'production',
    providerSubscriptionId: `snss_${id.replace(/-/g, '')}`, startsAt: seed.startsAt ? new Date(seed.startsAt) : null, replacesCheckoutId: null,
    ...(seed.coupon ? { chargeMode: 'merchant' as const, couponAmountMinor: seed.coupon.amountMinor, couponPayments: seed.coupon.payments } : {}),
  }))
  await db.query(
    `update public.subscription_checkouts
        set status = $2::text, provider_status = $3::text, payment_method = $4::text, next_charge_at = $5::timestamptz,
            paid_through_at = $6::timestamptz, activated_at = case when $8::boolean then $7::timestamptz end, cancelled_at = $9::timestamptz
      where id = $1::uuid`,
    [id, seed.status, seed.providerStatus ?? null, seed.paymentMethod ?? null, seed.nextChargeAt ?? null, seed.paidThroughAt ?? null, daysAgo(30),
      seed.activated ?? ['active', 'on_hold', 'paused'].includes(seed.status), seed.cancelledAt ?? null],
  )
  if (seed.firstChargeTimeSent) {
    // The mark a checkout created with a first charge date carries (the change that sends it records it like this).
    await audit(id, 'checkout_created', { firstChargeTimeSent: seed.firstChargeTimeSent })
  }
  ids[name] = id
  return id
}

async function seedPayment(name: string, checkoutId: string, input: { type?: 'AUTH' | 'CHARGE'; amountMinor?: number; status?: string; rawStatus?: string; periodEnd?: string | null; paidAt?: string }) {
  const [row] = await db.query(
    `insert into public.subscription_payments (checkout_id, profile_id, provider, provider_payment_id, payment_type, amount_minor, currency, status, raw_status, period_start, period_end, paid_at)
     values ($1::uuid, $2::uuid, 'cashfree', $3::text, $4::text, $5::bigint, 'INR', $6::text, $7::text, $8::timestamptz, $9::timestamptz, $10::timestamptz)
     returning id`,
    [checkoutId, member, `pay_${crypto.randomUUID()}`, input.type ?? 'CHARGE', input.amountMinor ?? monthly.amountMinor, input.status ?? 'success', input.rawStatus ?? 'SUCCESS',
      input.periodEnd ? daysAgo(40) : null, input.periodEnd ?? null, input.paidAt ?? daysAgo(5)],
  )
  payments[name] = String(row!.id)
  return payments[name]!
}

async function audit(checkoutId: string, action: string, details: Record<string, unknown>, createdAt?: string) {
  await db.query(
    `insert into public.payment_audit_events (actor_type, subject_type, subject_id, action, details, created_at)
     values ('system', 'subscription_checkout', $1::text, $2::text, $3::jsonb, coalesce($4::timestamptz, now()))`,
    [checkoutId, action, JSON.stringify(details), createdAt ?? null],
  )
}

/** Every row of the billing tables, to prove the list and "Mark as checked" change none of them. */
async function billingSnapshot() {
  const tables = ['subscription_checkouts', 'subscription_payments', 'account_subscriptions', 'plan_trials', 'plan_prices']
  const snapshot: Record<string, unknown> = {}
  for (const table of tables) snapshot[table] = await db.query(`select to_jsonb(t.*) as row from public.${table} t order by t.id::text`)
  const [audits] = await db.query(`select count(*)::int as count from public.payment_audit_events where subject_type <> 'billing_needs_attention'`)
  snapshot.otherAudits = audits!.count
  const [notifications] = await db.query(`select count(*)::int as count from public.notifications`)
  snapshot.notifications = notifications!.count
  return snapshot
}

beforeAll(async () => {
  db = await createTestDatabase()
  admin = await newProfile('Placeholder Admin')
  member = await newProfile('Placeholder Member')
  const [companyRow] = await db.query(`insert into public.companies (slug, name, created_by) values ('placeholder-org', 'Placeholder Org', $1::uuid) returning id`, [member])
  company = String(companyRow!.id)
  const [price] = await db.query(`select * from public.plan_prices where plan_code = 'creator_pro' and billing_interval = 'month' and active and not admin_only limit 1`)
  monthly = mapPlanPrice(price!)
  const [organizationPrice] = await db.query(`select * from public.plan_prices where plan_code = 'organization_pro' and billing_interval = 'month' and active and not admin_only limit 1`)
  organizationMonthly = mapPlanPrice(organizationPrice!)

  // (a) A set-aside new auto-pay whose cancel failed twice (still active at Cashfree); another one Cashfree since cancelled.
  const setAside = await seedCheckout('setAside', { status: 'replaced', providerStatus: 'ACTIVE' })
  await audit(setAside, 'set_aside_mandate_cancel_failed', { reason: 'cancel_failed' })
  await audit(setAside, 'set_aside_mandate_cancel_failed', { reason: 'cancel_failed' })
  const setAsideCancelled = await seedCheckout('setAsideCancelled', { status: 'replaced', providerStatus: 'CANCELLED' })
  await audit(setAsideCancelled, 'set_aside_mandate_cancel_failed', { reason: 'cancel_failed' })

  // (b) Payments kept for a refund review.
  const replaced = await seedCheckout('replaced', { status: 'replaced', providerStatus: 'CANCELLED' })
  await audit(replaced, 'charge_on_replaced_mandate', { paymentId: await seedPayment('onReplaced', replaced, {}) })
  await audit(replaced, 'charge_on_replaced_mandate_credited', { paymentId: await seedPayment('credited', replaced, {}) })

  // (b, from the data) Charges taken after the mandate closed, with and without the audit row; one taken before.
  for (const [name, setAside, audited] of [['replacedAudited', false, true], ['replacedUnaudited', false, false], ['setAsideAudited', true, true], ['setAsideUnaudited', true, false]] as const) {
    const id = await seedCheckout(name, { status: 'replaced', providerStatus: 'ACTIVE', activated: !setAside, ...(setAside ? { cancelledAt: daysAgo(10) } : {}) })
    await audit(id, 'mandate_replaced', {}, daysAgo(setAside ? 9 : 10))
    const paymentId = await seedPayment(`${name}Charge`, id, { paidAt: daysAgo(5) })
    if (audited) await audit(id, 'charge_on_replaced_mandate', { paymentId }, daysAgo(5))
  }
  const replacedLater = await seedCheckout('replacedLater', { status: 'replaced', providerStatus: 'CANCELLED', activated: true })
  await audit(replacedLater, 'mandate_replaced', {}, daysAgo(3))
  await seedPayment('chargeBeforeReplaced', replacedLater, { paidAt: daysAgo(5), periodEnd: daysAhead(25) })

  // (c) Late payments and near misses.
  await seedCheckout('lateUpi', { status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi', nextChargeAt: daysAgo(3) })
  await seedCheckout('enachWithinAllowance', { status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'enach', nextChargeAt: daysAgo(4) })
  await seedCheckout('lateEnach', { status: 'on_hold', providerStatus: 'ON_HOLD', paymentMethod: 'enach', nextChargeAt: daysAgo(6) })
  await seedCheckout('notLateYet', { status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi', nextChargeAt: daysAgo(1) })
  const covered = await seedCheckout('covered', { status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'card', nextChargeAt: daysAgo(10) })
  await seedPayment('coveredPayment', covered, { periodEnd: daysAhead(20) })
  await seedCheckout('paused', { status: 'paused', providerStatus: 'PAUSED', paymentMethod: 'upi', nextChargeAt: daysAgo(10) })
  await seedCheckout('organizationLate', { subject: { kind: 'company', companyId: company }, status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi', nextChargeAt: daysAgo(3) })

  // (d) Cashfree's first payment date against the date we sent.
  await seedCheckout('moved', { status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi', firstChargeTimeSent: daysAhead(1), nextChargeAt: daysAhead(10) })
  await seedCheckout('movedLittle', { status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'enach', firstChargeTimeSent: daysAhead(1), nextChargeAt: daysAhead(5) })
  await seedCheckout('laterStart', { status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi', startsAt: daysAhead(2), nextChargeAt: daysAhead(4) })
  const movedAudited = await seedCheckout('movedAudited', { status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi', nextChargeAt: daysAhead(20) })
  await audit(movedAudited, 'first_charge_moved_by_cashfree', { firstChargeTimeSent: daysAgo(15), nextScheduleDate: daysAgo(3) })
  await seedPayment('movedAuditedPaid', movedAudited, { periodEnd: daysAhead(20) })

  // (e) Payments for less than the price, and the ones that are not.
  const short = await seedCheckout('short', { status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi', nextChargeAt: daysAhead(25), paidThroughAt: daysAhead(25) })
  await seedPayment('shortPayment', short, { amountMinor: monthly.amountMinor - 100, periodEnd: null })
  await seedPayment('authorization', short, { type: 'AUTH', amountMinor: 100 })
  const coupon = await seedCheckout('coupon', { status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi', nextChargeAt: daysAhead(25), paidThroughAt: daysAhead(25), coupon: { amountMinor: Math.floor(monthly.amountMinor / 2), payments: 2 } })
  await seedPayment('couponPayment', coupon, { amountMinor: Math.floor(monthly.amountMinor / 2), periodEnd: daysAhead(25) })
  await seedPayment('couponAuthorization', coupon, { type: 'AUTH', amountMinor: 100 })
  const couponOver = await seedCheckout('couponOver', { status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi', nextChargeAt: daysAhead(25), paidThroughAt: daysAhead(25), coupon: { amountMinor: Math.floor(monthly.amountMinor / 2), payments: 1 } })
  const mismatch = await seedPayment('mismatch', couponOver, { amountMinor: Math.floor(monthly.amountMinor / 2), periodEnd: null })
  await audit(couponOver, 'charge_amount_mismatch', { paymentId: mismatch, amountMinor: Math.floor(monthly.amountMinor / 2), expectedAmountMinor: monthly.amountMinor, cycle: 2 })

  // A current plan, to show that no access row changes either.
  await db.query(
    `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, provider_subscription_id, current_period_started_at, current_period_ends_at, cancel_at_period_end)
     select $1::uuid, 'creator_pro', 'active', 'cashfree', c.provider_subscription_id, $2::timestamptz, $3::timestamptz, false from public.subscription_checkouts c where c.id = $4::uuid`,
    [member, daysAgo(5), daysAhead(28), short],
  )
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('Needs attention, from the billing tables and the audit trail', () => {
  it('lists each case once, and none of the near misses', async () => {
    const { open, checked } = await repository().list(NOW)
    expect(checked).toEqual([])
    expect(open.map((item) => item.key).sort()).toEqual([
      `mandate_not_cancelled:${ids.setAside}`,
      `refund_review:${payments.onReplaced}`,
      `refund_review:${payments.credited}`,
      `payment_late:${ids.lateUpi}:${daysAgo(3).slice(0, 10)}`,
      `payment_late:${ids.lateEnach}:${daysAgo(6).slice(0, 10)}`,
      `payment_late:${ids.organizationLate}:${daysAgo(3).slice(0, 10)}`,
      `first_charge_moved:${ids.moved}`,
      `first_charge_moved:${ids.movedAudited}`,
      `short_payment:${payments.shortPayment}`,
      `short_payment:${payments.mismatch}`,
      `refund_review:${payments.replacedAuditedCharge}`,
      `refund_review:${payments.replacedUnauditedCharge}`,
      `refund_review:${payments.setAsideAuditedCharge}`,
      `refund_review:${payments.setAsideUnauditedCharge}`,
    ].sort())
  })

  it('lists a charge on a replaced or set-aside mandate exactly once, with or without its audit row; never a charge taken before', async () => {
    const { open } = await repository().list(NOW)
    for (const name of ['replacedAuditedCharge', 'replacedUnauditedCharge', 'setAsideAuditedCharge', 'setAsideUnauditedCharge']) {
      expect(open.filter((item) => item.paymentId === payments[name])).toHaveLength(1)
    }
    expect(open.find((item) => item.paymentId === payments.replacedAuditedCharge)!.reason).toMatch(/^Charged on an auto-pay that had already been replaced/)
    expect(open.find((item) => item.paymentId === payments.replacedUnauditedCharge)!.reason).toMatch(/^Charged on an auto-pay after it had been replaced/)
    expect(open.find((item) => item.paymentId === payments.setAsideUnauditedCharge)!.reason).toMatch(/^Charged on a new auto-pay that was set aside \(never activated\)/)
    // A normal charge on an active mandate, and one taken before its mandate was replaced: no refund review.
    for (const name of ['coveredPayment', 'chargeBeforeReplaced', 'couponPayment']) {
      expect(open.filter((item) => item.paymentId === payments[name])).toEqual([])
    }
  })

  it('shows who it is, the plan, amount, date and reason, with the admin page link', async () => {
    const { open } = await repository().list(NOW)
    const setAside = open.find((item) => item.kind === 'mandate_not_cancelled')!
    expect(setAside).toMatchObject({ subjectName: 'Placeholder Member', subjectHref: `/admin/users/${member}`, planCode: 'creator_pro', interval: 'month', amountMinor: monthly.amountMinor })
    expect(setAside.reason).toContain('(2 times)')
    const organization = open.find((item) => item.checkoutId === ids.organizationLate)!
    expect(organization).toMatchObject({ subjectName: 'Placeholder Org', subjectHref: '/admin/organizations', planCode: 'organization_pro', amountMinor: organizationMonthly.amountMinor })
    const mismatch = open.find((item) => item.key === `short_payment:${payments.mismatch}`)!
    expect(mismatch.amountMinor).toBe(Math.floor(monthly.amountMinor / 2))
    expect(mismatch.reason).toContain('should be')
    const moved = open.find((item) => item.key === `first_charge_moved:${ids.moved}`)!
    expect(moved.at).toBe(daysAhead(10))
  })

  it('"Mark as checked" records one audit row by the administrator; the item leaves the open list and the count', async () => {
    const before = await billingSnapshot()
    const count = await repository().countOpen(NOW)
    expect(count).toBe(14)
    const key = `refund_review:${payments.onReplaced}`

    const outcome = await inTx((tx) => recordNeedsAttentionChecked(tx as never, { key, adminId: admin, now: NOW }))
    expect(outcome.status).toBe('recorded')
    const marks = await db.query(`select * from public.payment_audit_events where subject_type = 'billing_needs_attention'`)
    expect(marks).toEqual([expect.objectContaining({ actor_type: 'admin', actor_profile_id: admin, subject_id: key, action: 'needs_attention_checked' })])
    expect(marks[0]!.details).toMatchObject({ kind: 'refund_review', checkoutId: ids.replaced, paymentId: payments.onReplaced })

    const { open, checked } = await repository().list(NOW)
    expect(open.map((item) => item.key)).not.toContain(key)
    expect(checked).toEqual([expect.objectContaining({ key, checked: expect.objectContaining({ byName: 'Placeholder Admin' }) })])
    expect(await repository().countOpen(NOW)).toBe(count - 1)

    // A second click, and a key the list does not show, change nothing.
    expect((await inTx((tx) => recordNeedsAttentionChecked(tx as never, { key, adminId: admin, now: NOW }))).status).toBe('already_checked')
    expect((await inTx((tx) => recordNeedsAttentionChecked(tx as never, { key: `payment_late:${ids.notLateYet}:2027-01-19`, adminId: admin, now: NOW }))).status).toBe('not_found')
    expect(await db.query(`select 1 from public.payment_audit_events where subject_type = 'billing_needs_attention'`)).toHaveLength(1)

    // Nothing in the billing tables (checkouts, payments, access, trials, prices), their audit trail or notifications changed.
    expect(await billingSnapshot()).toEqual(before)
  })

  it('a set-aside mandate leaves the list once Cashfree reports it cancelled', async () => {
    await db.query(`update public.subscription_checkouts set provider_status = 'CANCELLED' where id = $1::uuid`, [ids.setAside])
    const { open } = await repository().list(NOW)
    expect(open.map((item) => item.kind)).not.toContain('mandate_not_cancelled')
    await db.query(`update public.subscription_checkouts set provider_status = 'ACTIVE' where id = $1::uuid`, [ids.setAside])
  })

  it('a late payment leaves the list once a successful payment covers its due date', async () => {
    await seedPayment('lateUpiPaid', ids.lateUpi!, { periodEnd: daysAhead(27) })
    const { open } = await repository().list(NOW)
    expect(open.map((item) => item.checkoutId)).not.toContain(ids.lateUpi)
  })
})
