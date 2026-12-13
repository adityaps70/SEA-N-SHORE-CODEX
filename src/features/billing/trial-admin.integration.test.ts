import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Auto-pay free trials (owner, 10 Dec), Admin › Billing › Free trials, against the real schema (PGlite, every migration
 * including 0121): the list shows each trial's type and filters by it; an auto-pay trial is joined to its checkout
 * (plan_trials.checkout_id), its mandate's own 'cashfree' access row, its first charge and its pause time; and the
 * early-access names are read for the admin page. Placeholder data only.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { insertCheckout, mapPlanPrice } = await import('./subscription-store')
const { createSubscriptionRepository } = await import('./subscription-repository')
const { createTrialAdminRepository } = await import('./trial-admin-repository')
const { adminTrialSummary } = await import('./trial-admin')

type Tx = { query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<{ rows: T[] }> }
const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
  db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) as never[] }) }))

const repository = () => createSubscriptionRepository({ query: (text, values) => db.query(text, values) })

const STARTED = '2027-01-05T04:30:00.000Z'
const FREE_UNTIL = '2027-02-05T04:30:00.000Z'
/** The instant a timestamp string names (null stays null), whatever offset it was written with. */
const instant = (value: string | null | undefined) => (value ? Date.parse(value) : null)

let paidMember = ''
let pausedMember = ''
let oldMember = ''
let company = ''
let paidTrial = ''
let pausedTrial = ''
let oldTrial = ''
let paidCheckout = ''
let pausedCheckout = ''
let monthly: ReturnType<typeof mapPlanPrice>

async function trialCheckout(profileId: string, status: string, extra: { paymentMethod?: string; cancelledAt?: string; nextChargeAt?: string } = {}) {
  const id = crypto.randomUUID()
  await inTx((tx) => insertCheckout(tx as never, {
    id, subject: { kind: 'profile', profileId }, createdBy: profileId, price: monthly, environment: 'sandbox',
    providerSubscriptionId: `snss_${id.replace(/-/g, '')}`, startsAt: new Date(FREE_UNTIL), replacesCheckoutId: null, trialUntil: new Date(FREE_UNTIL),
  }))
  await db.query(
    `update public.subscription_checkouts
        set status = $2::text, activated_at = $3::timestamptz, payment_method = $4::text, cancelled_at = $5::timestamptz, next_charge_at = $6::timestamptz
      where id = $1::uuid`,
    [id, status, STARTED, extra.paymentMethod ?? null, extra.cancelledAt ?? null, extra.nextChargeAt ?? FREE_UNTIL],
  )
  return id
}

async function mandateTrial(profileId: string, checkoutId: string, input: { endedAt?: string; endedReason?: string } = {}) {
  const [row] = await db.query(
    `insert into public.plan_trials (profile_id, plan_code, started_by, started_at, ends_at, ended_at, ended_reason, terms, checkout_id)
     values ($1::uuid, 'creator_pro', $1::uuid, $2::timestamptz, $3::timestamptz, $4::timestamptz, $5::text, 'mandate', $6::uuid) returning id`,
    [profileId, STARTED, FREE_UNTIL, input.endedAt ?? null, input.endedReason ?? null, checkoutId],
  )
  // The mandate's own access row (provider_subscription_id is unique per provider).
  await db.query(
    `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, provider_subscription_id, current_period_started_at, current_period_ends_at, cancel_at_period_end)
     select $1::uuid, 'creator_pro', 'active', 'cashfree', c.provider_subscription_id, $2::timestamptz, '2027-03-08T04:30:00.000Z', c.status in ('cancelled', 'paused')
       from public.subscription_checkouts c where c.id = $3::uuid`,
    [profileId, STARTED, checkoutId],
  )
  return String(row!.id)
}

async function charge(checkoutId: string, input: { type?: 'AUTH' | 'CHARGE'; status: string; at: string; rawStatus?: string; failureReason?: string }) {
  await db.query(
    `insert into public.subscription_payments (checkout_id, profile_id, provider, provider_payment_id, payment_type, amount_minor, currency, status, raw_status, failure_reason, scheduled_for, paid_at, created_at)
     select c.id, c.profile_id, 'cashfree', 'pay_' || md5(random()::text), $2::text, c.amount_minor, 'INR', $3::text, $4::text, $5::text, $6::timestamptz,
            case when $3::text = 'success' then $7::timestamptz end, $7::timestamptz
       from public.subscription_checkouts c where c.id = $1::uuid`,
    [checkoutId, input.type ?? 'CHARGE', input.status, input.rawStatus ?? input.status.toUpperCase(), input.failureReason ?? null, FREE_UNTIL, input.at],
  )
}

beforeAll(async () => {
  db = await createTestDatabase()
  const people = await db.query(
    `insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder Paid'), (gen_random_uuid(), 'Placeholder Paused'), (gen_random_uuid(), 'Placeholder Old Terms') returning id`,
  )
  ;[paidMember, pausedMember, oldMember] = people.map((row) => String(row.id))
  const [org] = await db.query(`insert into public.companies (slug, name, created_by) values ('placeholder-trial-org', 'Placeholder Trial Org', $1) returning id`, [paidMember])
  company = String(org!.id)
  const [price] = await db.query(`select * from public.plan_prices where plan_code = 'creator_pro' and billing_interval = 'month' and active limit 1`)
  monthly = mapPlanPrice(price!)

  // Auto-pay trial, first payment taken, then auto-renew turned off 20 hours later.
  paidCheckout = await trialCheckout(paidMember, 'cancelled', { paymentMethod: 'upi', cancelledAt: '2027-02-06T02:00:00.000Z', nextChargeAt: '2027-03-05T04:30:00.000Z' })
  paidTrial = await mandateTrial(paidMember, paidCheckout, { endedAt: '2027-02-05T07:00:00.000Z', endedReason: 'converted' })
  await charge(paidCheckout, { type: 'AUTH', status: 'success', at: '2027-01-05T04:31:00.000Z' })
  await charge(paidCheckout, { status: 'failed', at: '2027-02-05T04:35:00.000Z', failureReason: 'Insufficient balance' })
  await charge(paidCheckout, { status: 'success', at: '2027-02-05T06:00:00.000Z' })
  await charge(paidCheckout, { status: 'success', at: '2027-02-05T06:05:00.000Z', rawStatus: 'DUPLICATE_CYCLE' })

  // Auto-pay trial whose mandate is paused, with a failed first charge.
  pausedCheckout = await trialCheckout(pausedMember, 'paused')
  pausedTrial = await mandateTrial(pausedMember, pausedCheckout)
  await charge(pausedCheckout, { status: 'failed', at: '2027-02-05T04:35:00.000Z', failureReason: 'Mandate paused' })
  await charge(pausedCheckout, { status: 'failed', at: '2027-02-06T04:35:00.000Z', failureReason: 'Retry failed' })
  await db.query(
    `insert into public.payment_audit_events (actor_type, subject_type, subject_id, action, created_at)
     values ('provider', 'subscription_checkout', $1::text, 'mandate_paused', '2027-01-20T10:00:00.000Z'),
            ('provider', 'subscription_checkout', $1::text, 'mandate_paused', '2027-01-25T10:00:00.000Z'),
            ('provider', 'subscription_checkout', $1::text, 'mandate_active', '2027-01-22T10:00:00.000Z')`,
    [pausedCheckout],
  )

  // A no-payment trial on the old terms, still running, with its 'trial' access row.
  const [old] = await db.query(
    `insert into public.plan_trials (profile_id, plan_code, started_by, started_at, ends_at) values ($1::uuid, 'creator_pro', $1::uuid, now() - interval '10 days', now() + interval '80 days') returning id`,
    [oldMember],
  )
  oldTrial = String(old!.id)
  await db.query(
    `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, provider_subscription_id, current_period_started_at, current_period_ends_at)
     values ($1::uuid, 'creator_pro', 'trialing', 'trial', $2::text, now() - interval '10 days', now() + interval '80 days')`,
    [oldMember, `trial_${oldTrial}`],
  )
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('Admin › Billing › Free trials list (auto-pay trials, migration 0121)', () => {
  it('lists every trial with its type, and filters by auto-pay or no-payment', async () => {
    const all = await repository().listTrialsForAdmin(200)
    expect(all.map((row) => row.trial.id)).toEqual(expect.arrayContaining([paidTrial, pausedTrial, oldTrial]))
    expect(Object.fromEntries(all.map((row) => [row.trial.id, row.trial.terms]))).toMatchObject({ [paidTrial]: 'mandate', [pausedTrial]: 'mandate', [oldTrial]: 'no_payment' })
    const autoPay = await repository().listTrialsForAdmin(200, { terms: 'mandate' })
    expect(autoPay.map((row) => row.trial.id).sort()).toEqual([paidTrial, pausedTrial].sort())
    const old = await repository().listTrialsForAdmin(200, { terms: 'no_payment' })
    expect(old.map((row) => row.trial.id)).toEqual([oldTrial])
  })

  it('keeps the no-payment trial’s own trial access row and no checkout', async () => {
    const [row] = await repository().listTrialsForAdmin(200, { terms: 'no_payment' })
    expect(row).toMatchObject({
      subjectName: 'Placeholder Old Terms', checkout: null, firstCharge: null, pausedAt: null,
      access: { status: 'trialing', billingProvider: 'trial', providerSubscriptionId: `trial_${oldTrial}` },
    })
  })

  it('joins an auto-pay trial to its checkout, its own cashfree access row and its first successful charge', async () => {
    const row = (await repository().listTrialsForAdmin(200, { terms: 'mandate' })).find((entry) => entry.trial.id === paidTrial)!
    expect(row.checkout).toMatchObject({ id: paidCheckout, status: 'cancelled', paymentMethod: 'upi' })
    // Compared as instants: the database session may report timestamps with a local offset on a non-UTC machine.
    expect(instant(row.checkout!.trialUntil)).toBe(instant(FREE_UNTIL))
    expect(row.access).toMatchObject({ status: 'active', billingProvider: 'cashfree', providerSubscriptionId: row.checkout!.providerSubscriptionId, cancelAtPeriodEnd: true })
    // Not the AUTH payment, not the earlier failed attempt, not the duplicate: the first successful charge.
    expect(row.firstCharge).toMatchObject({ paymentType: 'CHARGE', status: 'success' })
    expect(instant(row.firstCharge!.paidAt)).toBe(instant('2027-02-05T06:00:00.000Z'))
    expect(row.pausedAt).toBeNull()

    const summary = adminTrialSummary(row, { now: new Date('2027-02-07T00:00:00.000Z'), refundWindow48h: true })
    expect(summary.autoPay).toMatchObject({ refundMarker: true })
    expect(instant(summary.autoPay!.firstChargeOn)).toBe(instant(FREE_UNTIL))
    expect(instant(summary.autoPay!.autoRenewOffAt)).toBe(instant('2027-02-06T02:00:00.000Z'))
    expect(adminTrialSummary(row, { now: new Date('2027-02-07T00:00:00.000Z'), refundWindow48h: false }).autoPay?.refundMarker).toBe(false)
  })

  it('shows a paused auto-pay trial’s latest charge attempt and its latest pause time', async () => {
    const row = (await repository().listTrialsForAdmin(200, { terms: 'mandate' })).find((entry) => entry.trial.id === pausedTrial)!
    expect(row.checkout).toMatchObject({ id: pausedCheckout, status: 'paused', paymentMethod: null })
    expect(row.firstCharge).toMatchObject({ status: 'failed', failureReason: 'Retry failed' })
    expect(row.pausedAt).toBe('2027-01-25T10:00:00.000Z')
    expect(adminTrialSummary(row, { now: new Date('2027-02-07T00:00:00.000Z'), refundWindow48h: true }).autoPay).toMatchObject({
      autoRenewOffAt: '2027-01-25T10:00:00.000Z', firstPaidAt: null, refundMarker: false,
    })
  })
})

describe('early-access names (admin page only)', () => {
  it('finds a member or organization by id, and names each listed id (null when gone)', async () => {
    const trialAdmin = createTrialAdminRepository({ query: (text, values) => db.query(text, values) })
    await expect(trialAdmin.findAccount('profile', paidMember)).resolves.toEqual({ kind: 'profile', id: paidMember, name: 'Placeholder Paid' })
    await expect(trialAdmin.findAccount('company', company)).resolves.toEqual({ kind: 'company', id: company, name: 'Placeholder Trial Org' })
    await expect(trialAdmin.findAccount('company', paidMember)).resolves.toBeNull()
    const missing = '99999999-9999-4999-8999-999999999999'
    await expect(trialAdmin.describeAccounts({ profileIds: [pausedMember, missing], companyIds: [company] })).resolves.toEqual([
      { kind: 'profile', id: pausedMember, name: 'Placeholder Paused' },
      { kind: 'profile', id: missing, name: null },
      { kind: 'company', id: company, name: 'Placeholder Trial Org' },
    ])
    await expect(trialAdmin.describeAccounts({ profileIds: [], companyIds: [] })).resolves.toEqual([])
  })
})
