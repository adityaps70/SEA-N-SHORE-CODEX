import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import type { CheckoutClient, CreateCheckoutInput, OrderConfirmation, PaymentGateway, RefundInput } from '@/features/payments/types'

/**
 * Founding Member checkout end to end against the real schema (PGlite, every migration): the service with a fake
 * Cashfree. The switch, the terms version, the held place, the webhook and return page, the handover from a trial or a
 * plan on auto-pay, the GST invoice, payments that must be returned, the member's own refund within 7 days and the
 * credit note. Placeholder members only.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { createFoundingMemberService, FoundingTermsOutdatedError, FoundingPendingSignUpError } = await import('./founding-member-service')
const { FOUNDING_MEMBER_TERMS_VERSION } = await import('./founding-member-terms')
const { FoundingOfferClosedError, FOUNDING_MEMBER_PRICE_MINOR } = await import('./founding-member')
const { LifetimeRefundRefusedError, countSeatsTaken } = await import('./founding-member-repository')
const { listVisibleFoundingBadges, resetFoundingBadgeSupportForTests } = await import('./founding-badge-repository')
const { PaymentGatewayUnavailableError, RefundFailedError } = await import('@/features/payments/event-payment-service')
const { PaymentProviderError } = await import('@/features/payments/types')
const { issueMissingTaxDocuments } = await import('@/features/tax/tax-document-repository')

type Tx = { query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<{ rows: T[] }> }
const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
  db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) as never[] }) }))

const NOW = new Date('2027-01-05T06:00:00.000Z')
const ENDS_AT = '2027-02-28T18:29:59.000Z'
const BILLING = { stateCode: '27' }
const days = (count: number) => new Date(NOW.getTime() + count * 24 * 60 * 60_000)

let members: string[] = []
let next = 0
const member = () => members[next++]!
const customer = (id: string) => ({ id, email: 'placeholder@example.invalid', phone: '+919999999999', name: 'Placeholder Member' })

function fakeCashfree() {
  const cashfreeClient = (providerOrderId: string, session: string): CheckoutClient => ({ provider: 'cashfree', providerOrderId, paymentSessionId: session, mode: 'sandbox' })
  const gateway = {
    name: 'cashfree' as const,
    requiresCustomerPhone: true,
    currencies: ['INR'] as const,
    createCheckout: vi.fn(async (input: CreateCheckoutInput) => ({
      providerOrderId: input.gatewayOrderId,
      providerSessionId: `session_${input.gatewayOrderId}`,
      client: cashfreeClient(input.gatewayOrderId, `session_${input.gatewayOrderId}`),
    })),
    restoreCheckout: vi.fn((stored: { providerOrderId: string; providerSessionId: string | null }) =>
      stored.providerSessionId ? cashfreeClient(stored.providerOrderId, stored.providerSessionId) : null),
    confirmOrder: vi.fn<(id: string) => Promise<OrderConfirmation>>(),
    refund: vi.fn(async (input: RefundInput) => ({ providerRefundId: `cfrf_${input.refundId}`, status: 'processed' as 'processed' | 'pending' | 'failed' })),
    verifyWebhook: () => true,
  }
  return gateway
}

let gateway: ReturnType<typeof fakeCashfree>
let clock: Date
let pendingSignUp: boolean
const stopAutoPay = vi.fn(async (profileId: string) => {
  // What subscription-service cancelAutoRenew(endNow) leaves behind: the auto-pay plan cancelled, ending now.
  await db.query(
    `update public.account_subscriptions set status = 'cancelled', current_period_ends_at = $2, cancel_at_period_end = true
     where profile_id = $1 and billing_provider = 'cashfree' and status in ('trialing', 'active', 'past_due')`,
    [profileId, clock.toISOString()],
  )
})
const logs: string[] = []

function service() {
  return createFoundingMemberService({
    getGateway: async () => gateway as unknown as PaymentGateway,
    hasPendingPlanSignUp: async () => pendingSignUp,
    stopAutoPay,
    now: () => clock,
    siteUrl: () => 'https://www.example.invalid',
    log: (message) => { logs.push(message) },
  })
}

/** Orders from earlier tests keep their places, so the default limit leaves room; a test about the limit sets its own. */
async function switchOn(seatLimit = 1000) {
  await db.query(
    `insert into public.site_settings (key, value) values ('founding_member_plan', $1::jsonb)
     on conflict (key) do update set value = excluded.value`,
    [JSON.stringify({ enabled: true, seatLimit, endsAt: ENDS_AT })],
  )
}

const start = (profileId: string, overrides: { termsVersion?: string } = {}) =>
  service().startCheckout({ profileId, customer: customer(profileId), billing: BILLING, termsVersion: overrides.termsVersion ?? FOUNDING_MEMBER_TERMS_VERSION })

async function orderRow(orderId: string) {
  return (await db.query(`select * from public.lifetime_plan_orders where id = $1`, [orderId]))[0]!
}

const providerOrderId = async (orderId: string) => String((await orderRow(orderId)).provider_order_id)

/** A verified Cashfree webhook, as cashfree-webhook.ts hands it over: inside a transaction, then afterCommit. */
async function webhook(event: Parameters<ReturnType<typeof service>['applyGatewayEvent']>[1]) {
  const result = await inTx((tx) => service().applyGatewayEvent(tx as never, event))
  if (result.afterCommit) await result.afterCommit()
  return result
}

const paid = async (orderId: string, overrides: { amountMinor?: number; paymentId?: string } = {}) =>
  webhook({
    kind: 'payment_succeeded',
    provider: 'cashfree',
    providerOrderId: await providerOrderId(orderId),
    providerPaymentId: overrides.paymentId ?? `cfpay_${orderId.slice(0, 8)}`,
    amountMinor: overrides.amountMinor ?? FOUNDING_MEMBER_PRICE_MINOR,
    currency: 'INR',
    occurredAt: clock.toISOString(),
  })

async function lifetimeAccess(profileId: string) {
  return db.query(
    `select * from public.account_subscriptions
     where profile_id = $1 and billing_provider = 'lifetime' and status = 'active' and current_period_ends_at is null`,
    [profileId],
  )
}

async function invoicesFor(orderId: string) {
  return db.query(`select * from public.tax_invoices where lifetime_order_id = $1`, [orderId])
}

beforeAll(async () => {
  db = await createTestDatabase()
  const values = Array.from({ length: 40 }, (_, index) => `(gen_random_uuid(), 'Placeholder Member ${index + 1}')`).join(', ')
  members = (await db.query(`insert into public.profiles (id, full_name) values ${values} returning id`)).map((row) => String(row.id))
}, 120_000)

afterAll(async () => {
  await db?.close()
})

beforeEach(async () => {
  gateway = fakeCashfree()
  clock = NOW
  pendingSignUp = false
  stopAutoPay.mockClear()
  logs.length = 0
  resetFoundingBadgeSupportForTests()
  await db.query(`delete from public.tax_document_emails`)
  await db.query(`delete from public.site_settings where key = 'founding_member_plan'`)
})

describe('starting the checkout', () => {
  it('refuses while the switch is off, without calling Cashfree or holding a place', async () => {
    const profileId = member()
    await expect(start(profileId)).rejects.toBeInstanceOf(FoundingOfferClosedError)
    expect(gateway.createCheckout).not.toHaveBeenCalled()
    expect(await db.query(`select 1 from public.lifetime_plan_orders where profile_id = $1`, [profileId])).toHaveLength(0)
  })

  it('refuses terms the member did not see (an older or unknown version)', async () => {
    await switchOn()
    const profileId = member()
    await expect(start(profileId, { termsVersion: 'founding-old' })).rejects.toBeInstanceOf(FoundingTermsOutdatedError)
    // The v2 draft a member may still have open in a tab: the approved text is version 2027-01-v1.
    await expect(start(profileId, { termsVersion: 'draft-2026-12-29-v2' })).rejects.toBeInstanceOf(FoundingTermsOutdatedError)
    expect(await db.query(`select 1 from public.lifetime_plan_orders where profile_id = $1`, [profileId])).toHaveLength(0)
  })

  it('refuses while a Creator Pro sign-up is waiting for the bank', async () => {
    await switchOn()
    pendingSignUp = true
    await expect(start(member())).rejects.toBeInstanceOf(FoundingPendingSignUpError)
    expect(gateway.createCheckout).not.toHaveBeenCalled()
  })

  it('holds a place and opens a ₹50,000 Cashfree checkout under the pln_ order id; a second click reopens it', async () => {
    await switchOn()
    const profileId = member()
    const first = await start(profileId)
    const row = await orderRow(first.orderId)
    expect(row).toMatchObject({ status: 'created', terms_version: FOUNDING_MEMBER_TERMS_VERSION, provider_session_id: `session_${row.provider_order_id}` })
    expect(String(row.provider_order_id)).toMatch(/^pln_[0-9a-f]{32}$/)
    expect(gateway.createCheckout).toHaveBeenCalledWith(expect.objectContaining({
      gatewayOrderId: row.provider_order_id,
      amountMinor: 5_000_000,
      currency: 'INR',
      returnUrl: `https://www.example.invalid/payments/return?order=${row.provider_order_id}`,
      notifyUrl: 'https://www.example.invalid/api/payments/cashfree/webhook',
    }))
    expect(first).toMatchObject({ amountMinor: 5_000_000, currency: 'INR', client: { provider: 'cashfree' } })

    const second = await start(profileId)
    expect(second.orderId).toBe(first.orderId)
    expect(gateway.createCheckout).toHaveBeenCalledTimes(1)
    expect(gateway.restoreCheckout).toHaveBeenCalledTimes(1)
  })

  it('frees the place again when Cashfree cannot create the order', async () => {
    await switchOn(1000)
    await switchOn((await inTx((tx) => countSeatsTaken(tx, clock))) + 1)
    const [first, second] = [member(), member()]
    gateway.createCheckout.mockRejectedValueOnce(new PaymentProviderError('provider_unreachable'))
    await expect(start(first)).rejects.toBeInstanceOf(PaymentGatewayUnavailableError)
    expect(await db.query(`select status from public.lifetime_plan_orders where profile_id = $1`, [first])).toEqual([{ status: 'failed' }])
    await expect(start(second)).resolves.toMatchObject({ amountMinor: 5_000_000 })
  })
})

describe('the payment', () => {
  it('starts lifetime access, issues the GST invoice and shows the badge, once', async () => {
    await switchOn()
    const profileId = member()
    const { orderId } = await start(profileId)
    const result = await paid(orderId)
    expect(result).toMatchObject({ handled: true })

    expect(await lifetimeAccess(profileId)).toHaveLength(1)
    const [invoice] = await invoicesFor(orderId)
    expect(invoice).toMatchObject({
      order_id: null,
      buyer_profile_id: profileId,
      supply_type: 'intra_state',
      currency: 'INR',
      description: 'Creator Pro, lifetime (Founding Member): Sea N Shore membership',
      buyer_company: null,
      buyer_gstin: null,
      sac: '998439',
    })
    expect(Number(invoice!.total_minor)).toBe(5_000_000)
    expect(Number(invoice!.cgst_minor) + Number(invoice!.sgst_minor) + Number(invoice!.taxable_minor)).toBe(5_000_000)
    expect(await db.query(`select 1 from public.tax_document_emails where document_id = $1`, [invoice!.id])).toHaveLength(1)
    expect(await listVisibleFoundingBadges([profileId], clock)).toEqual(new Set([profileId]))

    await paid(orderId)
    expect(await lifetimeAccess(profileId)).toHaveLength(1)
    expect(await invoicesFor(orderId)).toHaveLength(1)
  })

  it('keeps SAC 998439 on the invoice when the member adds a company GSTIN (owner, 1 Jan 2027)', async () => {
    await switchOn()
    const profileId = member()
    const { orderId } = await service().startCheckout({
      profileId,
      customer: customer(profileId),
      billing: { stateCode: '27', company: 'Fixture Shipping LLP', gstin: '27AASFB2030K1ZE' },
      termsVersion: FOUNDING_MEMBER_TERMS_VERSION,
    })
    await paid(orderId)
    const [invoice] = await invoicesFor(orderId)
    expect(invoice).toMatchObject({ buyer_company: 'Fixture Shipping LLP', buyer_gstin: '27AASFB2030K1ZE', supply_type: 'intra_state', sac: '998439' })
  })

  it('keeps the order open after a failed attempt, so the member can try again', async () => {
    await switchOn()
    const { orderId } = await start(member())
    await webhook({ kind: 'payment_failed', provider: 'cashfree', providerOrderId: await providerOrderId(orderId), providerPaymentId: null, reason: 'declined', dropped: false })
    expect(await orderRow(orderId)).toMatchObject({ status: 'created', failure_reason: 'declined' })
  })

  it('ends a no-payment trial when the lifetime plan starts', async () => {
    await switchOn()
    const profileId = member()
    await db.query(
      `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, current_period_started_at, current_period_ends_at)
       values ($1, 'creator_pro', 'trialing', 'trial', $2, $3)`,
      [profileId, NOW.toISOString(), days(20).toISOString()],
    )
    const { orderId } = await start(profileId)
    await paid(orderId)
    expect(stopAutoPay).not.toHaveBeenCalled()
    expect(await lifetimeAccess(profileId)).toHaveLength(1)
    expect(await db.query(`select status from public.account_subscriptions where profile_id = $1 and billing_provider = 'trial'`, [profileId])).toEqual([{ status: 'cancelled' }])
  })

  it('stops a monthly plan on auto-pay at Cashfree first, then starts the lifetime plan', async () => {
    await switchOn()
    const profileId = member()
    await db.query(
      `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, provider_subscription_id, current_period_started_at, current_period_ends_at)
       values ($1, 'creator_pro', 'active', 'cashfree', 'snss_placeholder_monthly', $2, $3)`,
      [profileId, NOW.toISOString(), days(25).toISOString()],
    )
    const { orderId } = await start(profileId)
    await paid(orderId)
    expect(stopAutoPay).toHaveBeenCalledWith(profileId)
    expect(await lifetimeAccess(profileId)).toHaveLength(1)
    expect(await invoicesFor(orderId)).toHaveLength(1)
  })

  it('keeps the current plan and tries again later when the auto-pay cannot be stopped', async () => {
    await switchOn()
    const profileId = member()
    await db.query(
      `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, provider_subscription_id, current_period_started_at, current_period_ends_at)
       values ($1, 'creator_pro', 'active', 'cashfree', 'snss_placeholder_yearly', $2, $3)`,
      [profileId, NOW.toISOString(), days(300).toISOString()],
    )
    const { orderId } = await start(profileId)
    stopAutoPay.mockRejectedValueOnce(new Error('cashfree down'))
    await paid(orderId)
    expect(await lifetimeAccess(profileId)).toHaveLength(0)
    expect(await db.query(`select 1 from public.account_subscriptions where profile_id = $1 and billing_provider = 'cashfree' and status = 'active'`, [profileId])).toHaveLength(1)
    expect(logs).toContain('founding_member_handover_failed')
    expect((await orderRow(orderId)).status).toBe('paid')

    await expect(service().finishWaitingOrders()).resolves.toMatchObject({ started: 1 })
    expect(await lifetimeAccess(profileId)).toHaveLength(1)
    expect(await invoicesFor(orderId)).toHaveLength(1)
  })

  it('returns a payment of the wrong amount in full, with no access and no invoice', async () => {
    await switchOn()
    const profileId = member()
    const { orderId } = await start(profileId)
    await paid(orderId, { amountMinor: 100 })
    expect(gateway.refund).toHaveBeenCalledWith(expect.objectContaining({ amountMinor: 100, currency: 'INR', refundId: expect.stringMatching(/^rf[0-9a-f]{32}1$/) }))
    expect(await orderRow(orderId)).toMatchObject({ status: 'refunded', refund_due_reason: 'wrong_amount' })
    expect(await lifetimeAccess(profileId)).toHaveLength(0)
    expect(await invoicesFor(orderId)).toHaveLength(0)
  })

  it('return page: confirms with Cashfree for the buyer only, and frees the place of a closed checkout', async () => {
    await switchOn()
    const [buyer, other, quitter] = [member(), member(), member()]
    const { orderId } = await start(buyer)
    const reference = await providerOrderId(orderId)
    await expect(service().confirmByProviderOrderId({ profileId: other, providerOrderId: reference })).resolves.toBeNull()

    gateway.confirmOrder.mockResolvedValueOnce({ status: 'paid', providerOrderId: reference, providerPaymentId: 'cfpay_return', amountMinor: 5_000_000, currency: 'INR', lastAttempt: 'succeeded', failureMessage: null })
    await expect(service().confirmByProviderOrderId({ profileId: buyer, providerOrderId: reference })).resolves.toMatchObject({ state: 'active' })
    expect(await lifetimeAccess(buyer)).toHaveLength(1)

    const quit = await start(quitter)
    const quitReference = await providerOrderId(quit.orderId)
    gateway.confirmOrder.mockResolvedValueOnce({ status: 'cancelled', providerOrderId: quitReference, providerPaymentId: null, amountMinor: null, currency: null, lastAttempt: 'dropped', failureMessage: null })
    await expect(service().confirmByProviderOrderId({ profileId: quitter, providerOrderId: quitReference })).resolves.toMatchObject({ state: 'expired' })
    expect(await orderRow(quit.orderId)).toMatchObject({ status: 'expired', seat_held_until: null })
  })
})

describe('a member with Creator Pro keeps it unless the ₹50,000 payment is kept (owner, 29 Dec 2026)', () => {
  async function yearlyMember() {
    const profileId = member()
    await db.query(
      `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, provider_subscription_id, current_period_started_at, current_period_ends_at)
       values ($1, 'creator_pro', 'active', 'cashfree', $2, $3, $4)`,
      [profileId, `snss_placeholder_${profileId.slice(0, 8)}`, NOW.toISOString(), days(300).toISOString()],
    )
    return profileId
  }
  async function trialMember() {
    const profileId = member()
    await db.query(
      `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, current_period_started_at, current_period_ends_at)
       values ($1, 'creator_pro', 'trialing', 'trial', $2, $3)`,
      [profileId, NOW.toISOString(), days(20).toISOString()],
    )
    return profileId
  }
  /** The member's Creator Pro rows, as they were before checkout: status and end date unchanged. */
  const plans = (profileId: string) =>
    db.query(`select billing_provider, status, current_period_ends_at from public.account_subscriptions where profile_id = $1 order by created_at`, [profileId])

  it.each([['yearly', yearlyMember], ['trial', trialMember]] as const)('a failed payment leaves the %s plan alone', async (_label, make) => {
    await switchOn()
    const profileId = await make()
    const before = await plans(profileId)
    const { orderId } = await start(profileId)
    await webhook({ kind: 'payment_failed', provider: 'cashfree', providerOrderId: await providerOrderId(orderId), providerPaymentId: null, reason: 'declined', dropped: false })
    await webhook({ kind: 'payment_failed', provider: 'cashfree', providerOrderId: await providerOrderId(orderId), providerPaymentId: null, reason: 'checkout_dropped', dropped: true })
    expect(await plans(profileId)).toEqual(before)
    expect(stopAutoPay).not.toHaveBeenCalled()
    expect(await lifetimeAccess(profileId)).toHaveLength(0)
  })

  it.each([['yearly', yearlyMember], ['trial', trialMember]] as const)('a cancelled checkout (return page) leaves the %s plan alone', async (_label, make) => {
    await switchOn()
    const profileId = await make()
    const before = await plans(profileId)
    const { orderId } = await start(profileId)
    const reference = await providerOrderId(orderId)
    gateway.confirmOrder.mockResolvedValueOnce({ status: 'cancelled', providerOrderId: reference, providerPaymentId: null, amountMinor: null, currency: null, lastAttempt: 'dropped', failureMessage: null })
    await expect(service().confirmByProviderOrderId({ profileId, providerOrderId: reference })).resolves.toMatchObject({ state: 'expired' })
    expect(await plans(profileId)).toEqual(before)
    expect(stopAutoPay).not.toHaveBeenCalled()
    expect(await lifetimeAccess(profileId)).toHaveLength(0)
  })

  it('a hold that runs out without payment leaves the plan alone', async () => {
    await switchOn()
    const profileId = await yearlyMember()
    const before = await plans(profileId)
    const { orderId } = await start(profileId)
    clock = new Date(NOW.getTime() + 31 * 60_000)
    await start(member())
    expect((await orderRow(orderId)).status).toBe('expired')
    expect(await plans(profileId)).toEqual(before)
    expect(stopAutoPay).not.toHaveBeenCalled()
  })

  it.each([['yearly', yearlyMember], ['trial', trialMember]] as const)('after a 7-day refund the earlier %s plan does not come back', async (_label, make) => {
    await switchOn()
    const profileId = await make()
    const { orderId } = await start(profileId)
    await paid(orderId)
    expect(await lifetimeAccess(profileId)).toHaveLength(1)
    await service().refund({ orderId, actor: { type: 'member', profileId }, reason: 'member_requested_within_window', memberProfileId: profileId })
    const current = await db.query(
      `select billing_provider from public.account_subscriptions
       where profile_id = $1 and status in ('trialing', 'active', 'past_due') and (current_period_ends_at is null or current_period_ends_at > $2)`,
      [profileId, clock.toISOString()],
    )
    expect(current).toEqual([])
  })
})

describe('refunds', () => {
  async function boughtBy(profileId: string) {
    await switchOn()
    const { orderId } = await start(profileId)
    await paid(orderId)
    return orderId
  }

  it('the member gets a full refund within 7 days: access, place and badge end, and a credit note is issued', async () => {
    const profileId = member()
    const orderId = await boughtBy(profileId)
    clock = days(6)
    await expect(service().refund({ orderId, actor: { type: 'member', profileId }, reason: 'member_requested_within_window', memberProfileId: profileId }))
      .resolves.toMatchObject({ state: 'refunded' })
    expect(gateway.refund).toHaveBeenCalledWith(expect.objectContaining({ amountMinor: 5_000_000, providerPaymentId: `cfpay_${orderId.slice(0, 8)}` }))
    expect(await orderRow(orderId)).toMatchObject({ status: 'refunded', refund_status: 'processed' })
    expect(await lifetimeAccess(profileId)).toHaveLength(0)
    expect(await listVisibleFoundingBadges([profileId], clock)).toEqual(new Set())
    const [invoice] = await invoicesFor(orderId)
    const notes = await db.query(`select * from public.tax_credit_notes where invoice_id = $1`, [invoice!.id])
    expect(notes).toHaveLength(1)
    expect(Number(notes[0]!.total_minor)).toBe(5_000_000)

    await expect(service().refund({ orderId, actor: { type: 'member', profileId }, reason: 'again', memberProfileId: profileId }))
      .rejects.toMatchObject({ reason: 'already_refunded' })
    expect(gateway.refund).toHaveBeenCalledTimes(1)
  })

  it('refuses the member after 7 days, and anyone but the buyer, without calling Cashfree', async () => {
    const [profileId, stranger] = [member(), member()]
    const orderId = await boughtBy(profileId)
    clock = days(8)
    await expect(service().refund({ orderId, actor: { type: 'member', profileId }, reason: 'late', memberProfileId: profileId }))
      .rejects.toMatchObject({ reason: 'window_closed' })
    clock = days(1)
    await expect(service().refund({ orderId, actor: { type: 'member', profileId: stranger }, reason: 'not mine', memberProfileId: stranger }))
      .rejects.toBeInstanceOf(LifetimeRefundRefusedError)
    expect(gateway.refund).not.toHaveBeenCalled()
    expect(await lifetimeAccess(profileId)).toHaveLength(1)
  })

  it('a pending refund keeps access until the refund webhook confirms it', async () => {
    const profileId = member()
    const orderId = await boughtBy(profileId)
    gateway.refund.mockResolvedValueOnce({ providerRefundId: 'cfrf_pending', status: 'pending' })
    await expect(service().refund({ orderId, actor: { type: 'admin', profileId: member() }, reason: 'admin_refund' }))
      .resolves.toMatchObject({ state: 'refund_pending' })
    expect(await lifetimeAccess(profileId)).toHaveLength(1)
    await expect(service().refund({ orderId, actor: { type: 'admin' }, reason: 'twice' })).rejects.toMatchObject({ reason: 'refund_in_progress' })

    await webhook({ kind: 'refund_updated', provider: 'cashfree', providerOrderId: await providerOrderId(orderId), providerPaymentId: null, providerRefundId: 'cfrf_pending', refundId: null, amountMinor: 5_000_000, status: 'processed' })
    expect(await orderRow(orderId)).toMatchObject({ status: 'refunded' })
    expect(await lifetimeAccess(profileId)).toHaveLength(0)
  })

  it('a refund Cashfree rejects changes nothing and can be tried again', async () => {
    const profileId = member()
    const orderId = await boughtBy(profileId)
    gateway.refund.mockResolvedValueOnce({ providerRefundId: 'cfrf_no', status: 'failed' })
    await expect(service().refund({ orderId, actor: { type: 'admin' }, reason: 'admin_refund' })).rejects.toBeInstanceOf(RefundFailedError)
    expect(await orderRow(orderId)).toMatchObject({ status: 'paid', refund_status: 'failed' })
    expect(await lifetimeAccess(profileId)).toHaveLength(1)
    await expect(service().refund({ orderId, actor: { type: 'admin' }, reason: 'admin_refund' })).resolves.toMatchObject({ state: 'refunded' })
    expect(gateway.refund.mock.calls[1]![0].refundId).toMatch(/2$/)
  })

  it('a part refund from the Cashfree dashboard keeps the plan', async () => {
    const profileId = member()
    const orderId = await boughtBy(profileId)
    await webhook({ kind: 'refund_updated', provider: 'cashfree', providerOrderId: await providerOrderId(orderId), providerPaymentId: null, providerRefundId: 'cfrf_part', refundId: null, amountMinor: 1_000, status: 'processed' })
    expect(await orderRow(orderId)).toMatchObject({ status: 'paid' })
    expect(await lifetimeAccess(profileId)).toHaveLength(1)
    expect(logs).toContain('founding_member_partial_refund')
  })
})

describe('the invoice sweep', () => {
  it('issues a lifetime invoice that the payment could not, and nothing twice', async () => {
    await switchOn()
    const profileId = member()
    const { orderId } = await start(profileId)
    await paid(orderId)
    const [invoice] = await invoicesFor(orderId)
    await db.query(`delete from public.tax_document_emails where document_id = $1`, [invoice!.id])
    await expect(issueMissingTaxDocuments((work) => inTx((tx) => work(tx as never)))).resolves.toMatchObject({ invoices: 0 })
    expect(await invoicesFor(orderId)).toHaveLength(1)
  })
})
