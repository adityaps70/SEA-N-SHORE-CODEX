import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Plan coupons, Part B (owner 1 Dec), against the real schema (PGlite, every migration): migration 0115's columns and
 * checks (every existing and non-coupon checkout is 'auto'; only a checkout with both discount figures is 'merchant'),
 * the job's queries (merchant charges due, notices due, the notice marker), the notice recipients, the paid-cycle
 * count the billing page and the ledger use, and the admin uses log.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { createSqlCouponGate, createPlanCouponRepository } = await import('./plan-coupon-repository')
const { createSqlBillingStore, insertCheckout, mapPlanPrice } = await import('./subscription-store')
const { createAdminTestPrice, createSubscriptionRepository, deactivateAdminTestPrice, PlanPriceError, replacePlanPrice } = await import('./subscription-repository')
const { createCachedActivePrices } = await import('./plan-price-cache')
const { loadPublicPlanPrices } = await import('./public-prices')
const { planCouponInputSchema } = await import('./plan-coupons')

type Tx = { query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<{ rows: T[] }> }
const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
  db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) as never[] }) }))

const NOW = new Date('2026-12-02T06:00:00.000Z')
let member = ''
let owner = ''
let unverified = ''
let company = ''
let monthly: ReturnType<typeof mapPlanPrice>

const repository = () => createSubscriptionRepository({ query: (text, values) => db.query(text, values) })

beforeAll(async () => {
  db = await createTestDatabase()
  const rows = await db.query(
    `insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder Buyer'), (gen_random_uuid(), 'Placeholder Owner'), (gen_random_uuid(), 'Placeholder Unverified') returning id`,
  )
  ;[member, owner, unverified] = rows.map((row) => String(row.id))
  await db.query(
    `insert into public.identity_accounts (profile_id, provider, provider_subject, email, email_verified)
     values ($1, 'cognito', 'sub-buyer', 'buyer@sea-n-shore.dev', true), ($2, 'cognito', 'sub-owner', 'owner@sea-n-shore.dev', true),
            ($3, 'cognito', 'sub-unverified', 'unverified@sea-n-shore.dev', false)`,
    [member, owner, unverified],
  )
  const [org] = await db.query(`insert into public.companies (slug, name, created_by, is_verified) values ('placeholder-coupon-org', 'Placeholder Org', $1, true) returning id`, [owner])
  company = String(org!.id)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'owner', now())`, [company, owner])
  const [price] = await db.query(`select * from public.plan_prices where plan_code = 'creator_pro' and billing_interval = 'month' and active limit 1`)
  monthly = mapPlanPrice(price!)
}, 120_000)

afterAll(async () => {
  await db?.close()
})

async function checkoutFor(profileId: string, discount: { amountMinor: number; payments: number } | null, status = 'active') {
  const id = crypto.randomUUID()
  await inTx((tx) => insertCheckout(tx as never, {
    id, subject: { kind: 'profile', profileId }, createdBy: profileId, price: monthly, environment: 'sandbox',
    providerSubscriptionId: `snss_${id.replace(/-/g, '')}`, startsAt: null, replacesCheckoutId: null,
    ...(discount ? { chargeMode: 'merchant' as const, couponAmountMinor: discount.amountMinor, couponPayments: discount.payments } : {}),
  }))
  await db.query(
    `update public.subscription_checkouts set status = $2::text, activated_at = now(), next_charge_at = $3::timestamptz where id = $1::uuid`,
    [id, status, '2026-12-03T06:00:00.000Z'],
  )
  return id
}

async function paymentFor(checkoutId: string, input: { cycle: number | string; status: string; amountMinor: number; rawStatus?: string; scheduledFor?: string }) {
  const rows = await db.query(
    `insert into public.subscription_payments (checkout_id, profile_id, provider, provider_payment_id, payment_type, amount_minor, currency, status, raw_status, scheduled_for)
     select c.id, c.profile_id, 'cashfree', 'sc' || replace(c.id::text, '-', '') || $2::text, 'CHARGE', $3::bigint, 'INR', $4::text, $5::text, $6::timestamptz
       from public.subscription_checkouts c where c.id = $1::uuid
     returning id`,
    [checkoutId, String(input.cycle), input.amountMinor, input.status, input.rawStatus ?? 'PENDING', input.scheduledFor ?? '2026-12-04T06:00:00.000Z'],
  )
  return String(rows[0]!.id)
}

describe('plan coupon discounts in the database (migration 0115)', () => {
  it('keeps every existing and non-coupon checkout on auto, and stores a discount only on a merchant checkout', async () => {
    const plain = await checkoutFor(member, null)
    const discounted = await checkoutFor(member, { amountMinor: 8000, payments: 3 })
    const store = (tx: Tx) => createSqlBillingStore(tx as never)
    await expect(inTx((tx) => store(tx).getCheckout(plain))).resolves.toMatchObject({ chargeMode: 'auto', couponAmountMinor: null, couponPayments: null })
    await expect(inTx((tx) => store(tx).getCheckout(discounted))).resolves.toMatchObject({ chargeMode: 'merchant', couponAmountMinor: 8000, couponPayments: 3, amountMinor: monthly.amountMinor })

    // The table refuses anything else: a mode it does not know, discount figures on an auto checkout, a merchant
    // checkout without them, a "discount" at or above the plan price, below ₹1, or for more than 36 payments.
    const set = (sql: string) => db.query(`update public.subscription_checkouts set ${sql} where id = $1::uuid`, [discounted])
    await expect(set(`charge_mode = 'other'`)).rejects.toThrow(/subscription_checkouts_charge_mode_check/)
    await expect(db.query(`update public.subscription_checkouts set coupon_amount_minor = 8000, coupon_payments = 3 where id = $1::uuid`, [plain])).rejects.toThrow(/subscription_checkouts_coupon_discount_check/)
    await expect(set(`coupon_amount_minor = null`)).rejects.toThrow(/subscription_checkouts_coupon_discount_check/)
    await expect(set(`coupon_amount_minor = amount_minor`)).rejects.toThrow(/subscription_checkouts_coupon_discount_check/)
    await expect(set(`coupon_amount_minor = 99`)).rejects.toThrow(/subscription_checkouts_coupon_discount_check/)
    await expect(set(`coupon_payments = 37`)).rejects.toThrow(/subscription_checkouts_coupon_discount_check/)
    const [column] = await db.query(`select column_default, is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'subscription_checkouts' and column_name = 'charge_mode'`)
    expect(column).toMatchObject({ column_default: "'auto'::text", is_nullable: 'NO' })
  })

  it('lists only merchant checkouts for the job unless every mandate is asked for, with their paid cycles', async () => {
    const plain = await checkoutFor(member, null)
    const discounted = await checkoutFor(member, { amountMinor: 8000, payments: 3 })
    await paymentFor(discounted, { cycle: 1, status: 'success', amountMinor: 8000, rawStatus: 'SUCCESS' })
    const merchantOnly = await repository().listChargesDue(NOW, 48, 200, { merchantOnly: true })
    expect(merchantOnly.map((row) => row.checkout.id)).toContain(discounted)
    expect(merchantOnly.map((row) => row.checkout.id)).not.toContain(plain)
    expect(merchantOnly.every((row) => row.checkout.chargeMode === 'merchant')).toBe(true)
    expect(merchantOnly.find((row) => row.checkout.id === discounted)?.paidCycles).toBe(1)
    const every = await repository().listChargesDue(NOW, 48, 200)
    expect(every.map((row) => row.checkout.id)).toEqual(expect.arrayContaining([plain, discounted]))
    await expect(repository().countPaidCycles(discounted)).resolves.toBe(1)
    await expect(inTx((tx) => createSqlBillingStore(tx as never).countSuccessfulCharges(discounted, null))).resolves.toBe(1)
  })

  it('lists each raised merchant charge for its notice until it is marked sent, once', async () => {
    const discounted = await checkoutFor(member, { amountMinor: 8000, payments: 3 })
    const raised = await paymentFor(discounted, { cycle: 2, status: 'pending', amountMinor: 8000 })
    await paymentFor(discounted, { cycle: 3, status: 'pending', amountMinor: 8000, rawStatus: 'RAISE_ERROR' })
    await paymentFor(discounted, { cycle: 4, status: 'pending', amountMinor: 10000, scheduledFor: '2026-12-01T06:00:00.000Z' })
    const plain = await checkoutFor(member, null)
    await paymentFor(plain, { cycle: 2, status: 'pending', amountMinor: 10000 })

    const due = await repository().listChargeNoticesDue(NOW)
    expect(due.map((row) => row.payment.id)).toEqual([raised])
    expect(due[0]).toMatchObject({ checkout: { id: discounted, chargeMode: 'merchant' }, payment: { amountMinor: 8000, status: 'pending', paymentType: 'CHARGE' } })
    await expect(repository().markChargeNoticeSent(raised, NOW)).resolves.toBe(true)
    await expect(repository().markChargeNoticeSent(raised, NOW)).resolves.toBe(false)
    await expect(repository().listChargeNoticesDue(NOW)).resolves.toEqual([])

    // A cancelled mandate's charge gets no notice.
    const cancelled = await checkoutFor(member, { amountMinor: 8000, payments: 3 }, 'cancelled')
    await paymentFor(cancelled, { cycle: 1, status: 'pending', amountMinor: 8000 })
    await expect(repository().listChargeNoticesDue(NOW)).resolves.toEqual([])
  })

  it('Round 2 live test (6 Dec): lists charges that never reached Cashfree on a closed mandate, and stores a moved date', async () => {
    const closed = await checkoutFor(member, { amountMinor: 8000, payments: 3 }, 'cancelled')
    const refused = await paymentFor(closed, { cycle: 1, status: 'pending', amountMinor: 8000, rawStatus: 'RAISE_ERROR' })
    const stale = await paymentFor(closed, { cycle: 2, status: 'pending', amountMinor: 8000, rawStatus: 'RAISING' })
    const inFlight = await paymentFor(closed, { cycle: 3, status: 'pending', amountMinor: 8000, rawStatus: 'RAISING' })
    const taken = await paymentFor(closed, { cycle: 4, status: 'pending', amountMinor: 8000 })
    await db.query(`update public.subscription_payments set cf_payment_id = '99' where id = $1::uuid`, [taken])
    await db.query(`update public.subscription_payments set updated_at = $2::timestamptz where id = any($1::uuid[])`, [[stale, inFlight], '2026-12-02T04:00:00.000Z'])
    await db.query(`update public.subscription_payments set updated_at = $2::timestamptz where id = $1::uuid`, [inFlight, '2026-12-02T05:30:00.000Z'])
    const open = await checkoutFor(member, { amountMinor: 8000, payments: 3 })
    await paymentFor(open, { cycle: 1, status: 'pending', amountMinor: 8000, rawStatus: 'RAISE_ERROR' })

    const ours = new Set([closed, open])
    const listed = (await repository().listStrandedCharges(NOW, 200)).filter((payment) => ours.has(payment.checkoutId))
    expect(listed.map((payment) => payment.id).sort()).toEqual([refused, stale].sort())

    const store = (tx: Tx) => createSqlBillingStore(tx as never)
    await expect(inTx((tx) => store(tx).updatePayment(refused, { scheduledFor: '2026-12-07T09:00:00.000Z', rawStatus: 'RAISING' })))
      .resolves.toMatchObject({ scheduledFor: '2026-12-07T09:00:00.000Z', rawStatus: 'RAISING' })
    await expect(inTx((tx) => store(tx).updatePayment(refused, { status: 'cancelled', rawStatus: 'NOT_RAISED', failureReason: 'plan_ended' })))
      .resolves.toMatchObject({ status: 'cancelled', rawStatus: 'NOT_RAISED' })
    const after = (await repository().listStrandedCharges(NOW, 200)).filter((payment) => ours.has(payment.checkoutId))
    expect(after.map((payment) => payment.id)).toEqual([stale])
  })

  it('live Cashfree test (Dec): lists the raised, still-pending charges of a merchant mandate, and those of closed ones still ahead', async () => {
    const closed = await checkoutFor(member, { amountMinor: 8000, payments: 3 }, 'cancelled')
    const raised = await paymentFor(closed, { cycle: 2, status: 'pending', amountMinor: 8000, scheduledFor: '2026-12-03T08:00:00.000Z' })
    const overdue = await paymentFor(closed, { cycle: 3, status: 'pending', amountMinor: 8000, scheduledFor: '2026-12-01T08:00:00.000Z' })
    await paymentFor(closed, { cycle: 4, status: 'pending', amountMinor: 8000, rawStatus: 'RAISE_ERROR' })
    await paymentFor(closed, { cycle: 5, status: 'pending', amountMinor: 8000, rawStatus: 'RAISING' })
    await paymentFor(closed, { cycle: 1, status: 'success', amountMinor: 8000, rawStatus: 'SUCCESS' })
    await paymentFor(closed, { cycle: '1r', status: 'cancelled', amountMinor: 8000, rawStatus: 'CANCELLED' })
    const replaced = await checkoutFor(member, { amountMinor: 8000, payments: 3 }, 'replaced')
    const onReplaced = await paymentFor(replaced, { cycle: 2, status: 'pending', amountMinor: 8000 })
    const open = await checkoutFor(member, { amountMinor: 8000, payments: 3 })
    const onOpen = await paymentFor(open, { cycle: 2, status: 'pending', amountMinor: 8000 })
    const plain = await checkoutFor(member, null, 'cancelled')
    const onPlain = await paymentFor(plain, { cycle: 2, status: 'pending', amountMinor: 10000 })

    // Turning auto-renew off: this mandate's raised charges, whatever their date; never another mandate's.
    await expect(repository().listRaisedPendingCharges(closed).then((rows) => rows.map((row) => row.id))).resolves.toEqual([overdue, raised])
    await expect(repository().listRaisedPendingCharges(open).then((rows) => rows.map((row) => row.id))).resolves.toEqual([onOpen])
    await expect(repository().listRaisedPendingCharges(plain)).resolves.toEqual([])
    // Global merchant charge mode: the job raises an 'auto' mandate's renewals too, so they are listed as well.
    await expect(repository().listRaisedPendingCharges(plain, { merchantOnly: false }).then((rows) => rows.map((row) => row.id))).resolves.toEqual([onPlain])
    await expect(repository().listRaisedPendingCharges(closed, { merchantOnly: false }).then((rows) => rows.map((row) => row.id))).resolves.toEqual([overdue, raised])

    // The billing job: closed merchant mandates only, debit date still ahead.
    const ours = new Set([closed, replaced, open, plain])
    const listed = (await repository().listRaisedChargesOnClosedMandates(NOW, 200)).filter((row) => ours.has(row.checkout.id))
    expect(listed.map((row) => [row.checkout.id, row.checkout.status, row.payment.id]).sort()).toEqual([
      [closed, 'cancelled', raised],
      [replaced, 'replaced', onReplaced],
    ].sort())
    const listedRaised = listed.find((row) => row.payment.id === raised)!.payment
    expect(listedRaised).toMatchObject({ checkoutId: closed, status: 'pending', rawStatus: 'PENDING', amountMinor: 8000 })
    expect(Date.parse(listedRaised.scheduledFor!)).toBe(Date.parse('2026-12-03T08:00:00.000Z'))

    const everyMandate = (await repository().listRaisedChargesOnClosedMandates(NOW, 200, { merchantOnly: false })).filter((row) => ours.has(row.checkout.id))
    expect(everyMandate.map((row) => row.payment.id).sort()).toEqual([raised, onReplaced, onPlain].sort())

    await inTx((tx) => createSqlBillingStore(tx as never).updatePayment(raised, { status: 'cancelled', rawStatus: 'CANCELLED', failureReason: 'auto_renew_off' }))
    const after = (await repository().listRaisedChargesOnClosedMandates(NOW, 200)).filter((row) => ours.has(row.checkout.id))
    expect(after.map((row) => row.payment.id)).toEqual([onReplaced])
  })

  it('Owner (7 Dec): lists each approved mandate once for its "auto-pay is set up" email (migration 0119), with its first payment', async () => {
    const plain = await checkoutFor(member, null)
    const discounted = await checkoutFor(member, { amountMinor: 8000, payments: 3 })
    await paymentFor(discounted, { cycle: 1, status: 'pending', amountMinor: 8000, scheduledFor: '2026-12-03T08:00:00.000Z' })
    const paid = await checkoutFor(member, null)
    const taken = await paymentFor(paid, { cycle: 1, status: 'success', amountMinor: 10000, rawStatus: 'SUCCESS' })
    await db.query(`update public.subscription_payments set paid_at = $2::timestamptz where id = $1::uuid`, [taken, '2026-12-02T05:00:00.000Z'])
    const cancelled = await checkoutFor(member, null, 'cancelled')
    const old = await checkoutFor(member, null)
    await db.query(`update public.subscription_checkouts set activated_at = $2::timestamptz where id = $1::uuid`, [old, '2026-11-24T06:00:00.000Z'])

    const ours = new Set([plain, discounted, paid, cancelled, old])
    const listed = (await repository().listSetupEmailsDue(NOW, 200)).filter((row) => ours.has(row.checkout.id))
    expect(Object.fromEntries(listed.map((row) => [row.checkout.id, { firstScheduledFor: row.firstScheduledFor, firstPaidAt: row.firstPaidAt }]))).toEqual({
      [plain]: { firstScheduledFor: null, firstPaidAt: null },
      [discounted]: { firstScheduledFor: '2026-12-03T08:00:00.000Z', firstPaidAt: null },
      [paid]: { firstScheduledFor: null, firstPaidAt: '2026-12-02T05:00:00.000Z' },
    })
    await expect(repository().markSetupEmailSent(plain, NOW)).resolves.toBe(true)
    await expect(repository().markSetupEmailSent(plain, NOW)).resolves.toBe(false)
    const after = (await repository().listSetupEmailsDue(NOW, 200)).map((row) => row.checkout.id)
    expect(after).not.toContain(plain)
    expect(after).toContain(discounted)

    // A new mandate starts empty: the column has no default left after the migration.
    const [column] = await db.query(`select column_default from information_schema.columns where table_schema = 'public' and table_name = 'subscription_checkouts' and column_name = 'setup_email_sent_at'`)
    expect(column).toEqual({ column_default: null })
  })

  it('sends the notice to the member, or the organization’s owner, at a verified address', async () => {
    await expect(repository().listChargeNoticeRecipients({ kind: 'profile', profileId: member })).resolves.toEqual([{ profileId: member, email: 'buyer@sea-n-shore.dev' }])
    await expect(repository().listChargeNoticeRecipients({ kind: 'company', companyId: company })).resolves.toEqual([{ profileId: owner, email: 'owner@sea-n-shore.dev' }])
    // No verified address: nobody to email (the job then marks the notice done with nothing sent).
    await expect(repository().listChargeNoticeRecipients({ kind: 'profile', profileId: unverified })).resolves.toEqual([{ profileId: unverified, email: null }])
  })

  it('shows the billing page the paid cycles of a merchant plan, and the administrator the discounted payments left per use', async () => {
    const discounted = await checkoutFor(owner, { amountMinor: 8000, payments: 3 })
    await paymentFor(discounted, { cycle: 1, status: 'success', amountMinor: 8000, rawStatus: 'SUCCESS' })
    await paymentFor(discounted, { cycle: 2, status: 'success', amountMinor: 8000, rawStatus: 'SUCCESS' })
    await db.query(
      `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, provider_subscription_id, current_period_started_at, current_period_ends_at)
       select profile_id, 'creator_pro', 'active', 'cashfree', provider_subscription_id, now(), now() + interval '30 days' from public.subscription_checkouts where id = $1::uuid`,
      [discounted],
    )
    const billing = await repository().getSubjectBilling({ kind: 'profile', profileId: owner })
    expect(billing).toMatchObject({ accessIsCurrent: true, checkout: { id: discounted, chargeMode: 'merchant' }, paidCycles: 2 })

    const coupons = createPlanCouponRepository((text, values) => db.query(text, values))
    const coupon = await coupons.create(planCouponInputSchema.parse({
      code: 'twenty', note: null, planCodes: ['creator_pro'], intervals: ['month'], discountKind: 'percent', percentOff: 20, freeMonths: null,
      periods: 3, newSubscribersOnly: false, usageLimit: null, perSubjectLimit: 1, validFrom: null, validUntil: null,
    }), owner)
    expect(coupon).toMatchObject({ code: 'TWENTY', percentOff: 20, periods: 3 })
    await inTx((tx) => createSqlCouponGate((text, values) => db.query(text, values)).insertRedemption(tx as never, {
      couponId: coupon.id, checkoutId: discounted, subject: { kind: 'profile', profileId: owner }, code: coupon.code, coupon,
      baseAmountMinor: monthly.amountMinor, freeUntil: NOW, createdBy: owner,
    }))
    const [use] = await coupons.listUses()
    expect(use).toMatchObject({ code: 'TWENTY', discount: { percentOff: 20, amountMinor: 8000, payments: 3, paid: 2, left: 1 } })
  })
})

describe('one success per payment number (owner 2 Dec)', () => {
  it('finds a payment number already paid by either attempt, and never counts a second success as a paid payment', async () => {
    const discounted = await checkoutFor(member, { amountMinor: 8000, payments: 3 })
    await paymentFor(discounted, { cycle: 1, status: 'success', amountMinor: 8000, rawStatus: 'SUCCESS' })
    await paymentFor(discounted, { cycle: '2r', status: 'success', amountMinor: 8000, rawStatus: 'SUCCESS' })
    const duplicate = await paymentFor(discounted, { cycle: 2, status: 'success', amountMinor: 8000, rawStatus: 'DUPLICATE_CYCLE' })
    const hex = discounted.replace(/-/g, '')
    const store = (tx: Tx) => createSqlBillingStore(tx as never)
    await expect(inTx((tx) => store(tx).hasSuccessfulChargeWithIds(discounted, [`sc${hex}2`, `sc${hex}2r`], duplicate))).resolves.toBe(true)
    await expect(inTx((tx) => store(tx).hasSuccessfulChargeWithIds(discounted, [`sc${hex}3`, `sc${hex}3r`], null))).resolves.toBe(false)
    await expect(inTx((tx) => store(tx).countSuccessfulCharges(discounted, null))).resolves.toBe(2)
    await expect(repository().countPaidCycles(discounted)).resolves.toBe(2)
    const due = await repository().listChargesDue(NOW, 48, 200, { merchantOnly: true })
    expect(due.find((row) => row.checkout.id === discounted)?.paidCycles).toBe(2)
  })
})

describe('admin-only daily test prices (owner 2 Dec, migration 0115)', () => {
  it('creates a ₹10 daily test price that only an administrator’s lookup returns, never the public lists or cache', async () => {
    const before = await repository().listActivePrices()
    const price = await inTx((tx) => createAdminTestPrice(tx as never, { plan: 'creator_pro', amountMinor: 1000, adminId: owner }))
    expect(price).toMatchObject({ planCode: 'creator_pro', interval: 'day', amountMinor: 1000, adminOnly: true, active: true })

    // Members and the public pages: never there.
    const active = await repository().listActivePrices()
    expect(active).toEqual(before)
    expect(active.some((row) => row.adminOnly || row.interval === 'day')).toBe(false)
    await expect(repository().getActivePrice('creator_pro', 'day')).resolves.toBeNull()
    const cached = createCachedActivePrices(((fn: () => unknown) => fn) as never, () => repository().listActivePrices())
    expect((await cached()).some((row) => row.adminOnly)).toBe(false)
    const publicPrices = await loadPublicPlanPrices({ listActivePrices: () => repository().listActivePrices() })
    expect(publicPrices.prices.some((row) => row.adminOnly || row.interval === 'day')).toBe(false)

    // An administrator's checkout (the server sets includeAdminOnly) and Admin › Billing.
    await expect(repository().getActivePrice('creator_pro', 'day', { includeAdminOnly: true })).resolves.toMatchObject({ id: price.id, adminOnly: true })
    // A member price for the same interval would always win over a test one, but a test price never takes a public interval.
    await expect(repository().getActivePrice('creator_pro', 'month', { includeAdminOnly: true })).resolves.toMatchObject({ adminOnly: false })
    await expect(repository().listAdminTestPrices({ activeOnly: true })).resolves.toEqual([expect.objectContaining({ id: price.id })])

    // A new test price replaces it; switching off leaves nothing on offer.
    const next = await inTx((tx) => createAdminTestPrice(tx as never, { plan: 'creator_pro', amountMinor: 2000, adminId: owner }))
    await expect(repository().listAdminTestPrices({ activeOnly: true })).resolves.toEqual([expect.objectContaining({ id: next.id, amountMinor: 2000 })])
    await expect(inTx((tx) => deactivateAdminTestPrice(tx as never, { priceId: next.id, adminId: owner }))).resolves.toMatchObject({ active: false })
    await expect(inTx((tx) => deactivateAdminTestPrice(tx as never, { priceId: next.id, adminId: owner }))).resolves.toBeNull()
    await expect(repository().getActivePrice('creator_pro', 'day', { includeAdminOnly: true })).resolves.toBeNull()
  })

  it('refuses the daily interval for member prices and checkouts, and a test price under ₹10, in the app and the database', async () => {
    await expect(inTx((tx) => createAdminTestPrice(tx as never, { plan: 'creator_pro', amountMinor: 999, adminId: owner }))).rejects.toBeInstanceOf(PlanPriceError)
    await expect(inTx((tx) => replacePlanPrice(tx as never, { plan: 'creator_pro', interval: 'day', amountMinor: 1000, adminId: owner }))).rejects.toBeInstanceOf(PlanPriceError)
    await expect(db.query(
      `insert into public.plan_prices (plan_code, billing_interval, amount_minor, currency, active, provider) values ('creator_pro', 'day', 1000, 'INR', false, 'cashfree')`,
    )).rejects.toThrow(/plan_prices_interval_check/)
    await expect(db.query(
      `insert into public.plan_prices (plan_code, billing_interval, amount_minor, currency, active, provider, admin_only) values ('creator_pro', 'day', 999, 'INR', false, 'cashfree', true)`,
    )).rejects.toThrow(/plan_prices_admin_only_amount_check/)
    await expect(db.query(
      `insert into public.plan_prices (plan_code, billing_interval, amount_minor, currency, active, provider) values ('creator_pro', 'week', 1000, 'INR', false, 'cashfree')`,
    )).rejects.toThrow(/plan_prices_interval_check/)
    // Member prices keep month, half_year and year exactly as before, from ₹1.
    const [{ count }] = await db.query(`select count(*)::int as count from public.plan_prices where not admin_only and billing_interval in ('month', 'half_year', 'year')`) as Array<{ count: number }>
    expect(count).toBeGreaterThan(0)

    // A checkout may be daily only when it was made with a test price.
    const plain = await checkoutFor(member, null)
    await expect(db.query(`update public.subscription_checkouts set billing_interval = 'day' where id = $1::uuid`, [plain])).rejects.toThrow(/subscription_checkouts_interval_check/)
    const testPrice = await inTx((tx) => createAdminTestPrice(tx as never, { plan: 'creator_pro', amountMinor: 1000, adminId: owner }))
    const id = crypto.randomUUID()
    const created = await inTx((tx) => insertCheckout(tx as never, {
      id, subject: { kind: 'profile', profileId: owner }, createdBy: owner, price: testPrice, environment: 'sandbox',
      providerSubscriptionId: `snss_${id.replace(/-/g, '')}`, startsAt: null, replacesCheckoutId: null,
      chargeMode: 'merchant', couponAmountMinor: 500, couponPayments: 2,
    }))
    expect(created).toMatchObject({ interval: 'day', adminTest: true, chargeMode: 'merchant', couponAmountMinor: 500, amountMinor: 1000 })
    await inTx((tx) => deactivateAdminTestPrice(tx as never, { priceId: testPrice.id, adminId: owner }))

    // A coupon may name the daily interval (only test prices have it).
    const coupons = createPlanCouponRepository((text, values) => db.query(text, values))
    const coupon = await coupons.create(planCouponInputSchema.parse({
      code: 'half2', note: 'Live test', planCodes: ['creator_pro'], intervals: ['day'], discountKind: 'percent', percentOff: 50, freeMonths: null,
      periods: 2, newSubscribersOnly: false, usageLimit: 1, perSubjectLimit: 1, validFrom: null, validUntil: null,
    }), owner)
    expect(coupon).toMatchObject({ code: 'HALF2', intervals: ['day'] })
    await expect(db.query(
      `insert into public.plan_coupons (code, plan_codes, intervals, discount_kind, percent_off, periods) values ('WEEKLY', '{creator_pro}', '{week}', 'percent', 50, 2)`,
    )).rejects.toThrow(/plan_coupons_intervals_check/)
  })
})
