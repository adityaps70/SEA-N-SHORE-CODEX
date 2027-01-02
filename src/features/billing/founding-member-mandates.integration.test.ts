import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import type { CheckoutClient, CreateCheckoutInput, OrderConfirmation, PaymentGateway, RefundInput } from '@/features/payments/types'
import type { CashfreeSubscription, CashfreeSubscriptionsClient } from './cashfree-subscriptions'

/**
 * Founding Member review (owner, 1 Jan 2027), against the real schema (PGlite, every migration including 0118): the
 * Founding Member service and the Creator Pro subscription service wired together as in production (real repositories,
 * SQL store and transactions), with fake Cashfree. The ledger never changes a lifetime row: a mandate approved, re-read
 * by the billing job or charged while lifetime is current gives no access, is closed, cancelled at Cashfree and listed in
 * "Needs attention" (a charge for a refund); every open mandate is closed when lifetime starts; auto-renew off and a
 * Founding Member refund afterwards; no Creator Pro checkout while a Founding Member payment is open or paid; the hourly
 * billing job finishes waiting orders and lists one waiting over 2 hours. Placeholder members only.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

// The production default of the billing job's Founding Member step (checked below): the runtime's finishWaitingOrders.
const runtimeFinish = vi.hoisted(() => ({ calls: 0 }))
vi.mock('./founding-member-runtime', () => ({
  foundingMemberService: { finishWaitingOrders: async () => { runtimeFinish.calls += 1; return { checked: 0, started: 0 } } },
}))

const { createFoundingMemberService } = await import('./founding-member-service')
const { FOUNDING_MEMBER_TERMS_VERSION } = await import('./founding-member-terms')
const { FOUNDING_MEMBER_PRICE_MINOR } = await import('./founding-member')
const { foundingOrderBlockingPlanCheckout, listLifetimeOrdersWaitingTooLong } = await import('./founding-member-repository')
const { createSubscriptionService, FoundingMemberOrderOpenError, NothingToCancelError } = await import('./subscription-service')
const { insertCheckout, mapPlanPrice } = await import('./subscription-store')
const { needsAttentionRepository } = await import('./needs-attention-repository')
const { CHARGE_WHILE_LIFETIME_PLAN, LIFETIME_PLAN_MANDATE_CANCEL_FAILED, LIFETIME_PLAN_MANDATE_CLOSED } = await import('./subscription-types')

const NOW = new Date('2027-01-05T06:00:00.000Z')
const ENDS_AT = '2027-03-31T18:29:00.000Z'
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const CONFIG = { clientId: 'TEST_PLACEHOLDER', clientSecret: 'cfsk_placeholder_secret', environment: 'sandbox' as const, international: false }

let members: string[] = []
let next = 0
const member = () => members[next++]!
let clock: Date
let monthly: ReturnType<typeof mapPlanPrice>
let logs: string[] = []

/** Cashfree's subscription statuses, per subscription id (ACTIVE unless set). */
const cashfreeStatus = new Map<string, string>()
function fakeSubscriptions() {
  return {
    getSubscription: vi.fn(async (id: string): Promise<CashfreeSubscription> => ({
      subscriptionId: id, cfSubscriptionId: `cf_${id.slice(-8)}`, sessionId: null, status: cashfreeStatus.get(id) ?? 'ACTIVE',
      nextScheduleDate: null, firstChargeTime: null, paymentMethod: 'upi', authorizationStatus: 'ACTIVE',
    } as CashfreeSubscription)),
    cancelSubscription: vi.fn(async (id: string) => {
      cashfreeStatus.set(id, 'CANCELLED')
      return null
    }),
    listSubscriptionPayments: vi.fn(async () => []),
    cancelSubscriptionPayment: vi.fn(async () => ({ outcome: 'cancelled', status: 'CANCELLED', httpStatus: null, cashfreeCode: null })),
  }
}
let subscriptionsClient: ReturnType<typeof fakeSubscriptions>

function fakePaymentGateway() {
  const client = (providerOrderId: string, session: string): CheckoutClient => ({ provider: 'cashfree', providerOrderId, paymentSessionId: session, mode: 'sandbox' })
  return {
    name: 'cashfree' as const,
    requiresCustomerPhone: true,
    currencies: ['INR'] as const,
    createCheckout: vi.fn(async (input: CreateCheckoutInput) => ({
      providerOrderId: input.gatewayOrderId,
      providerSessionId: `session_${input.gatewayOrderId}`,
      client: client(input.gatewayOrderId, `session_${input.gatewayOrderId}`),
    })),
    restoreCheckout: vi.fn((stored: { providerOrderId: string; providerSessionId: string | null }) =>
      stored.providerSessionId ? client(stored.providerOrderId, stored.providerSessionId) : null),
    confirmOrder: vi.fn<(id: string) => Promise<OrderConfirmation>>(),
    refund: vi.fn(async (input: RefundInput) => ({ providerRefundId: `cfrf_${input.refundId}`, status: 'processed' as const })),
    verifyWebhook: () => true,
  }
}
let gateway: ReturnType<typeof fakePaymentGateway>
let stopFails = false

/** The two services wired as in production (subscription-service singleton + founding-member-runtime). */
function services() {
  // The billing job calls the Founding Member service, which is built from this subscription service just below.
  const wired: { founding?: ReturnType<typeof createFoundingMemberService> } = {}
  const subscriptions = createSubscriptionService({
    loadConfig: async () => CONFIG,
    createClient: () => subscriptionsClient as unknown as CashfreeSubscriptionsClient,
    now: () => clock,
    siteUrl: () => 'https://www.example.invalid',
    syncVisibility: async () => undefined,
    trialSweep: async () => ({ closed: 0, reminders: 0, failures: 0 }),
    chargeNotices: async () => null,
    setupEmails: async () => null,
    log: (message) => { logs.push(message) },
    foundingMemberOrder: (profileId, at) => foundingOrderBlockingPlanCheckout(profileId, at),
    finishFoundingMemberOrders: () => wired.founding!.finishWaitingOrders(),
  })
  const founding = createFoundingMemberService({
    getGateway: async () => gateway as unknown as PaymentGateway,
    hasPendingPlanSignUp: async () => false,
    stopAutoPay: async (profileId) => {
      if (stopFails) throw new Error('cashfree unreachable')
      try {
        await subscriptions.cancelAutoRenew({ subject: { kind: 'profile', profileId }, actorProfileId: profileId, actorType: 'member', endNow: true })
      } catch (error) {
        if (!(error instanceof NothingToCancelError)) throw error
      }
    },
    closeOpenMandates: (profileId) => subscriptions.closeMandatesForLifetimePlan({ kind: 'profile', profileId }),
    now: () => clock,
    siteUrl: () => 'https://www.example.invalid',
    log: (message) => { logs.push(message) },
  })
  wired.founding = founding
  return { subscriptions, founding }
}

type Tx = { query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<{ rows: T[] }> }
const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
  db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) as never[] }) }))

async function switchOn() {
  await db.query(
    `insert into public.site_settings (key, value) values ('founding_member_plan', $1::jsonb)
     on conflict (key) do update set value = excluded.value`,
    [JSON.stringify({ enabled: true, seatLimit: 10, endsAt: ENDS_AT })],
  )
}

/** A Creator Pro mandate in the real table, with the given status (and its own access row when asked). */
async function mandate(profileId: string, input: { status: string; activated?: boolean; createdAt?: Date; paidThroughAt?: Date | null; access?: { status: string; endsAt: Date } }) {
  const id = crypto.randomUUID()
  const providerSubscriptionId = `snss_${id.replace(/-/g, '')}`
  await inTx((tx) => insertCheckout(tx as never, {
    id, subject: { kind: 'profile', profileId }, createdBy: profileId, price: monthly, environment: 'sandbox',
    providerSubscriptionId, startsAt: null, replacesCheckoutId: null,
  }))
  const createdAt = input.createdAt ?? new Date(clock.getTime() - HOUR)
  await db.query(
    `update public.subscription_checkouts
     set status = $2::text, activated_at = $3::timestamptz, created_at = $4::timestamptz, paid_through_at = $5::timestamptz,
         provider_status = case when $2::text in ('active') then 'ACTIVE' when $2::text = 'on_hold' then 'ON_HOLD' when $2::text = 'paused' then 'PAUSED' else 'INITIALIZED' end
     where id = $1::uuid`,
    [id, input.status, input.activated ? createdAt.toISOString() : null, createdAt.toISOString(), input.paidThroughAt?.toISOString() ?? null],
  )
  if (input.access) {
    await db.query(
      `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, provider_subscription_id, current_period_started_at, current_period_ends_at)
       values ($1, 'creator_pro', $2, 'cashfree', $3, $4, $5)`,
      [profileId, input.access.status, providerSubscriptionId, createdAt.toISOString(), input.access.endsAt.toISOString()],
    )
  }
  return { id, providerSubscriptionId }
}

const checkoutRow = async (id: string) => (await db.query(`select * from public.subscription_checkouts where id = $1`, [id]))[0]!

async function lifetimeRow(profileId: string) {
  return (await db.query(`select * from public.account_subscriptions where profile_id = $1 and billing_provider = 'lifetime'`, [profileId]))[0] ?? null
}

async function currentRows(profileId: string) {
  return db.query(
    `select billing_provider, provider_subscription_id from public.account_subscriptions
     where profile_id = $1 and status in ('trialing', 'active', 'past_due') and (current_period_ends_at is null or current_period_ends_at > $2)`,
    [profileId, clock.toISOString()],
  )
}

/** The lifetime row is exactly what the grant wrote: Founding Member, its pln_ order, no end date, not ending. */
async function expectLifetimeUntouched(profileId: string, orderProviderId: string) {
  expect(await lifetimeRow(profileId)).toMatchObject({
    billing_provider: 'lifetime', provider_subscription_id: orderProviderId, status: 'active', current_period_ends_at: null, cancel_at_period_end: false,
  })
  expect(await currentRows(profileId)).toEqual([{ billing_provider: 'lifetime', provider_subscription_id: orderProviderId }])
}

async function audits(checkoutId: string, action: string) {
  return db.query(
    `select details from public.payment_audit_events where subject_type = 'subscription_checkout' and subject_id = $1 and action = $2 order by created_at`,
    [checkoutId, action],
  )
}

/** Buys the Founding Member plan (webhook, then afterCommit as cashfree-webhook.ts runs it). */
async function buyLifetime(founding: ReturnType<typeof services>['founding'], profileId: string) {
  const { orderId } = await founding.startCheckout({
    profileId, customer: { id: profileId, email: 'placeholder@example.invalid', phone: '+919999999999', name: 'Placeholder Member' },
    billing: { stateCode: '27' }, termsVersion: FOUNDING_MEMBER_TERMS_VERSION,
  })
  const providerOrderId = String((await db.query(`select provider_order_id from public.lifetime_plan_orders where id = $1`, [orderId]))[0]!.provider_order_id)
  const result = await inTx((tx) => founding.applyGatewayEvent(tx as never, {
    kind: 'payment_succeeded', provider: 'cashfree', providerOrderId, providerPaymentId: `cfpay_${orderId.slice(0, 8)}`,
    amountMinor: FOUNDING_MEMBER_PRICE_MINOR, currency: 'INR', occurredAt: clock.toISOString(),
  }))
  if (result.afterCommit) await result.afterCommit()
  return { orderId, providerOrderId }
}

function signed(body: unknown) {
  const rawBody = JSON.stringify(body)
  const timestamp = String(clock.getTime())
  const signature = createHmac('sha256', CONFIG.clientSecret).update(timestamp + rawBody).digest('base64')
  return { rawBody, headers: new Headers({ 'x-webhook-timestamp': timestamp, 'x-webhook-signature': signature }) }
}
const ist = (date: Date) => new Date(date.getTime() + 5.5 * HOUR).toISOString().replace('Z', '+05:30').replace('.000', '')
const approvedWebhook = (subscriptionId: string) => signed({
  data: {
    subscription_details: { subscription_id: subscriptionId, cf_subscription_id: 'cf_placeholder', subscription_status: 'ACTIVE', next_schedule_date: ist(new Date(clock.getTime() + DAY)) },
    authorization_details: { authorization_status: 'ACTIVE', payment_method: 'upi' },
  },
  event_time: ist(clock),
  type: 'SUBSCRIPTION_STATUS_CHANGED',
})
const chargeWebhook = (subscriptionId: string, paymentId: string) => signed({
  data: {
    subscription_id: subscriptionId, payment_id: paymentId, cf_payment_id: `cf_${paymentId}`, payment_type: 'CHARGE', payment_amount: monthly.amountMinor / 100,
    payment_currency: 'INR', payment_status: 'SUCCESS', payment_initiated_date: ist(new Date(clock.getTime() - HOUR)),
  },
  event_time: ist(clock),
  type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
})

beforeAll(async () => {
  db = await createTestDatabase()
  const values = Array.from({ length: 30 }, (_, index) => `(gen_random_uuid(), 'Placeholder Member ${index + 1}')`).join(', ')
  members = (await db.query(`insert into public.profiles (id, full_name) values ${values} returning id`)).map((row) => String(row.id))
  const [price] = await db.query(`select * from public.plan_prices where plan_code = 'creator_pro' and billing_interval = 'month' and active limit 1`)
  monthly = mapPlanPrice(price!)
}, 120_000)

afterAll(async () => {
  await db?.close()
})

beforeEach(async () => {
  clock = NOW
  logs = []
  stopFails = false
  cashfreeStatus.clear()
  subscriptionsClient = fakeSubscriptions()
  gateway = fakePaymentGateway()
  await switchOn()
})

describe('the ledger never changes a lifetime row (real schema)', () => {
  it('(a) a monthly mandate approved after lifetime started: no access, closed, cancelled at Cashfree, listed', async () => {
    const { subscriptions, founding } = services()
    const profileId = member()
    const { providerOrderId } = await buyLifetime(founding, profileId)
    await expectLifetimeUntouched(profileId, providerOrderId)

    clock = new Date(NOW.getTime() + 2 * HOUR)
    const late = await mandate(profileId, { status: 'pending_approval' })
    await subscriptions.handleWebhook(approvedWebhook(late.providerSubscriptionId))
    await expectLifetimeUntouched(profileId, providerOrderId)
    expect(await checkoutRow(late.id)).toMatchObject({ status: 'replaced', activated_at: null, provider_status: 'CANCELLED' })
    expect(subscriptionsClient.cancelSubscription).toHaveBeenCalledWith(late.providerSubscriptionId)
    expect((await audits(late.id, LIFETIME_PLAN_MANDATE_CLOSED)).map((row) => row.details.trigger)).toEqual(['approved'])
    const listed = await needsAttentionRepository.list(clock)
    expect(listed.open.filter((item) => item.checkoutId === late.id).map((item) => item.kind)).toEqual(['lifetime_mandate'])

    // Turning off auto-renew afterwards: nothing on auto-pay; the lifetime row is not touched.
    await expect(subscriptions.cancelAutoRenew({ subject: { kind: 'profile', profileId }, actorProfileId: profileId })).rejects.toBeInstanceOf(NothingToCancelError)
    await expectLifetimeUntouched(profileId, providerOrderId)
  })

  it('(b) an already active mandate re-read by the billing job: closed and cancelled, the lifetime row never relinked', async () => {
    const { subscriptions, founding } = services()
    const profileId = member()
    const { providerOrderId } = await buyLifetime(founding, profileId)
    // A mandate approved but never linked to access (its setup finished after the hand-over), still live at Cashfree.
    const live = await mandate(profileId, { status: 'active', activated: true, paidThroughAt: new Date(NOW.getTime() + 20 * DAY) })
    clock = new Date(NOW.getTime() + 21 * HOUR)
    await subscriptions.runSweep()
    await expectLifetimeUntouched(profileId, providerOrderId)
    expect(await checkoutRow(live.id)).toMatchObject({ status: 'replaced', provider_status: 'CANCELLED' })
    const triggers = (await audits(live.id, LIFETIME_PLAN_MANDATE_CLOSED)).map((row) => row.details.trigger)
    expect(triggers.length).toBeGreaterThan(0)
    expect(triggers.every((trigger) => trigger === 'reread' || trigger === 'lifetime_started')).toBe(true)
    await expect(subscriptions.cancelAutoRenew({ subject: { kind: 'profile', profileId }, actorProfileId: profileId, endNow: true })).rejects.toBeInstanceOf(NothingToCancelError)
    await expectLifetimeUntouched(profileId, providerOrderId)
  })

  it('(b) the re-read itself: an active mandate the billing job reads back while lifetime is current', async () => {
    const { subscriptions, founding } = services()
    const profileId = member()
    const { providerOrderId } = await buyLifetime(founding, profileId)
    const live = await mandate(profileId, { status: 'active', activated: true, paidThroughAt: new Date(NOW.getTime() + 20 * DAY) })
    await subscriptions.refreshCheckout(live.id, { force: true })
    await expectLifetimeUntouched(profileId, providerOrderId)
    expect(await checkoutRow(live.id)).toMatchObject({ status: 'replaced', provider_status: 'CANCELLED' })
    expect((await audits(live.id, LIFETIME_PLAN_MANDATE_CLOSED)).map((row) => row.details.trigger)).toEqual(['reread'])
  })

  it('(c) a charge that succeeds on such a mandate: no access, listed for a refund, the mandate closed and cancelled', async () => {
    const { subscriptions, founding } = services()
    const profileId = member()
    const { providerOrderId } = await buyLifetime(founding, profileId)
    const live = await mandate(profileId, { status: 'active', activated: true, paidThroughAt: new Date(NOW.getTime() + HOUR) })
    clock = new Date(NOW.getTime() + 2 * HOUR)
    await subscriptions.handleWebhook(chargeWebhook(live.providerSubscriptionId, 'renewal_placeholder_1'))
    await expectLifetimeUntouched(profileId, providerOrderId)
    expect(await checkoutRow(live.id)).toMatchObject({ status: 'replaced', provider_status: 'CANCELLED' })
    const [payment] = await db.query(`select * from public.subscription_payments where checkout_id = $1`, [live.id])
    expect(payment).toMatchObject({ status: 'success', period_start: null, period_end: null })
    expect((await audits(live.id, CHARGE_WHILE_LIFETIME_PLAN)).map((row) => row.details.paymentId)).toEqual([payment!.id])
    expect((await audits(live.id, LIFETIME_PLAN_MANDATE_CLOSED)).map((row) => row.details.trigger)).toEqual(['charged'])

    const listed = await needsAttentionRepository.list(clock)
    const mine = listed.open.filter((item) => item.checkoutId === live.id)
    expect(mine.map((item) => item.kind).sort()).toEqual(['lifetime_mandate', 'refund_review'])
    expect(mine.find((item) => item.kind === 'refund_review')).toMatchObject({ paymentId: payment!.id, amountMinor: monthly.amountMinor })

    // Auto-renew off afterwards: no end date is put on the lifetime plan.
    await expect(subscriptions.cancelAutoRenew({ subject: { kind: 'profile', profileId }, actorProfileId: profileId })).rejects.toBeInstanceOf(NothingToCancelError)
    await expectLifetimeUntouched(profileId, providerOrderId)
  })

  it('a cancel Cashfree refuses is raised every hour and listed, until Cashfree cancels it', async () => {
    const { subscriptions, founding } = services()
    const profileId = member()
    await buyLifetime(founding, profileId)
    subscriptionsClient.cancelSubscription.mockImplementation(async () => { throw new Error('cashfree unreachable') })
    const late = await mandate(profileId, { status: 'pending_approval' })
    await subscriptions.handleWebhook(approvedWebhook(late.providerSubscriptionId))
    expect(await audits(late.id, LIFETIME_PLAN_MANDATE_CANCEL_FAILED)).toHaveLength(1)
    clock = new Date(NOW.getTime() + HOUR)
    await subscriptions.runSweep()
    expect(await audits(late.id, LIFETIME_PLAN_MANDATE_CANCEL_FAILED)).toHaveLength(2)
    const [item] = (await needsAttentionRepository.list(clock)).open.filter((entry) => entry.checkoutId === late.id)
    expect(item).toMatchObject({ kind: 'lifetime_mandate' })
    expect(item!.reason).toContain('failed 2 times')

    subscriptionsClient.cancelSubscription.mockImplementation(async (id: string) => { cashfreeStatus.set(id, 'CANCELLED'); return null })
    clock = new Date(NOW.getTime() + 2 * HOUR)
    await subscriptions.runSweep()
    expect(await checkoutRow(late.id)).toMatchObject({ status: 'replaced', provider_status: 'CANCELLED' })
    // Approved while lifetime was current: still listed (until checked), now as cancelled at Cashfree.
    const [after] = (await needsAttentionRepository.list(clock)).open.filter((entry) => entry.checkoutId === late.id)
    expect(after!.reason).toContain('Cashfree reports it cancelled')
  })
})

describe('when lifetime starts, every open mandate of the member is closed (real schema)', () => {
  it('closes old pending approvals, mandates whose waiting access lapsed, on hold and paused ones, and nobody else’s', async () => {
    const { founding } = services()
    const [profileId, other] = [member(), member()]
    const oldPending = await mandate(profileId, { status: 'pending_approval', createdAt: new Date(NOW.getTime() - 9 * DAY) })
    const lapsed = await mandate(profileId, { status: 'active', activated: true, createdAt: new Date(NOW.getTime() - 60 * DAY), paidThroughAt: new Date(NOW.getTime() - 20 * DAY), access: { status: 'expired', endsAt: new Date(NOW.getTime() - 17 * DAY) } })
    const onHold = await mandate(profileId, { status: 'on_hold', activated: true, createdAt: new Date(NOW.getTime() - 40 * DAY) })
    const paused = await mandate(profileId, { status: 'paused', activated: true, createdAt: new Date(NOW.getTime() - 40 * DAY) })
    const failed = await mandate(profileId, { status: 'failed' })
    const theirs = await mandate(other, { status: 'active', activated: true, createdAt: new Date(NOW.getTime() - 5 * DAY) })

    const { providerOrderId } = await buyLifetime(founding, profileId)
    await expectLifetimeUntouched(profileId, providerOrderId)
    for (const checkout of [oldPending, lapsed, onHold, paused]) {
      expect(await checkoutRow(checkout.id)).toMatchObject({ status: 'replaced', provider_status: 'CANCELLED' })
      expect((await audits(checkout.id, LIFETIME_PLAN_MANDATE_CLOSED)).map((row) => row.details.trigger)).toEqual(['lifetime_started'])
      expect(subscriptionsClient.cancelSubscription).toHaveBeenCalledWith(checkout.providerSubscriptionId)
    }
    expect((await checkoutRow(failed.id)).status).toBe('failed')
    expect((await checkoutRow(theirs.id)).status).toBe('active')
    // Cancelled at Cashfree when lifetime started: nothing left for the team.
    expect((await needsAttentionRepository.list(clock)).open.filter((item) => item.subject.kind === 'profile' && item.subject.profileId === profileId)).toEqual([])
  })

  it('stops the plan on auto-pay first, then closes the member’s other open setups', async () => {
    const { founding } = services()
    const profileId = member()
    const current = await mandate(profileId, { status: 'active', activated: true, createdAt: new Date(NOW.getTime() - 10 * DAY), paidThroughAt: new Date(NOW.getTime() + 20 * DAY), access: { status: 'active', endsAt: new Date(NOW.getTime() + 23 * DAY) } })
    const yearlySetup = await mandate(profileId, { status: 'pending_approval', createdAt: new Date(NOW.getTime() - 2 * DAY) })
    const { providerOrderId } = await buyLifetime(founding, profileId)
    await expectLifetimeUntouched(profileId, providerOrderId)
    expect((await checkoutRow(current.id)).status).toBe('cancelled')
    expect(await checkoutRow(yearlySetup.id)).toMatchObject({ status: 'replaced', provider_status: 'CANCELLED' })
  })

  it('the hourly billing job closes any left open (the close after the grant failed)', async () => {
    const { subscriptions, founding } = services()
    const profileId = member()
    subscriptionsClient.getSubscription.mockImplementation(async (id: string) => ({
      subscriptionId: id, cfSubscriptionId: null, sessionId: null, status: 'BANK_APPROVAL_PENDING', nextScheduleDate: null, firstChargeTime: null, paymentMethod: null, authorizationStatus: 'PENDING',
    } as CashfreeSubscription))
    const { providerOrderId } = await buyLifetime(founding, profileId)
    // Started after the grant's own close ran (or that close failed): older than 7 days, so only the lifetime step sees it.
    const stale = await mandate(profileId, { status: 'pending_approval', createdAt: new Date(NOW.getTime() - 30 * DAY) })
    const summary = await subscriptions.runSweep()
    expect(summary).toMatchObject({ lifetimeMandatesClosed: 1 })
    expect((await checkoutRow(stale.id)).status).toBe('replaced')
    expect(subscriptionsClient.cancelSubscription).toHaveBeenCalledWith(stale.providerSubscriptionId)
    await expectLifetimeUntouched(profileId, providerOrderId)
  })
})

describe('a Founding Member refund afterwards (real schema)', () => {
  it('ends the lifetime plan; no closed mandate comes back, even when Cashfree still reports it and charges it', async () => {
    const { subscriptions, founding } = services()
    const profileId = member()
    const live = await mandate(profileId, { status: 'pending_approval', createdAt: new Date(NOW.getTime() - HOUR) })
    const { orderId } = await buyLifetime(founding, profileId)
    expect((await checkoutRow(live.id)).status).toBe('replaced')

    clock = new Date(NOW.getTime() + 3 * DAY)
    await expect(founding.refund({ orderId, actor: { type: 'member', profileId }, reason: 'member_requested_within_window', memberProfileId: profileId }))
      .resolves.toMatchObject({ state: 'refunded' })
    expect(await lifetimeRow(profileId)).toMatchObject({ billing_provider: 'lifetime', status: 'cancelled' })
    expect(await currentRows(profileId)).toEqual([])

    // Cashfree still says ACTIVE and takes a payment: kept for a refund review, never a plan again.
    cashfreeStatus.set(live.providerSubscriptionId, 'ACTIVE')
    await subscriptions.handleWebhook(approvedWebhook(live.providerSubscriptionId))
    await subscriptions.handleWebhook(chargeWebhook(live.providerSubscriptionId, 'after_refund_placeholder'))
    await subscriptions.runSweep()
    expect((await checkoutRow(live.id)).status).toBe('replaced')
    expect(await currentRows(profileId)).toEqual([])
    expect(await audits(live.id, 'charge_on_replaced_mandate')).toHaveLength(1)
    await expect(subscriptions.cancelAutoRenew({ subject: { kind: 'profile', profileId }, actorProfileId: profileId })).rejects.toBeInstanceOf(NothingToCancelError)
  })
})

describe('no Creator Pro checkout while a Founding Member payment is open or paid (real schema)', () => {
  it('reads the member’s order: open while it may still be paid, paid until refunded', async () => {
    const { founding } = services()
    const profileId = member()
    await expect(foundingOrderBlockingPlanCheckout(profileId, clock)).resolves.toBeNull()
    const { orderId } = await founding.startCheckout({
      profileId, customer: { id: profileId, email: 'placeholder@example.invalid', phone: '+919999999999', name: 'Placeholder Member' },
      billing: { stateCode: '27' }, termsVersion: FOUNDING_MEMBER_TERMS_VERSION,
    })
    await expect(foundingOrderBlockingPlanCheckout(profileId, clock)).resolves.toBe('open')
    // The hold and Cashfree's checkout both ran out.
    await expect(foundingOrderBlockingPlanCheckout(profileId, new Date(NOW.getTime() + 31 * 60_000))).resolves.toBeNull()
    await db.query(`update public.lifetime_plan_orders set status = 'cancelled', seat_held_until = null where id = $1`, [orderId])

    const other = member()
    const bought = await buyLifetime(founding, other)
    await expect(foundingOrderBlockingPlanCheckout(other, clock)).resolves.toBe('paid')
    clock = new Date(NOW.getTime() + DAY)
    await founding.refund({ orderId: bought.orderId, actor: { type: 'member', profileId: other }, reason: 'member_requested_within_window', memberProfileId: other })
    await expect(foundingOrderBlockingPlanCheckout(other, clock)).resolves.toBeNull()
  })

  it('refuses the checkout before Cashfree is called', async () => {
    const { subscriptions, founding } = services()
    const profileId = member()
    await founding.startCheckout({
      profileId, customer: { id: profileId, email: 'placeholder@example.invalid', phone: '+919999999999', name: 'Placeholder Member' },
      billing: { stateCode: '27' }, termsVersion: FOUNDING_MEMBER_TERMS_VERSION,
    })
    await expect(subscriptions.startCheckout({ subject: { kind: 'profile', profileId }, actor: { id: profileId, email: 'placeholder@example.invalid' }, interval: 'month' }))
      .rejects.toEqual(new FoundingMemberOrderOpenError('open'))
    expect(await db.query(`select id from public.subscription_checkouts where profile_id = $1`, [profileId])).toEqual([])
  })
})

describe('the hourly billing job finishes waiting Founding Member orders (real schema)', () => {
  it('is wired by default (as the subscriptionService singleton is built), with or without Cashfree set up', async () => {
    const before = runtimeFinish.calls
    const quiet = { syncVisibility: async () => undefined, trialSweep: async () => ({ closed: 0, reminders: 0, failures: 0 }), now: () => clock, log: () => undefined }
    await createSubscriptionService({ ...quiet, loadConfig: async () => null }).runSweep()
    await createSubscriptionService({ ...quiet, loadConfig: async () => CONFIG, createClient: () => subscriptionsClient as unknown as CashfreeSubscriptionsClient, chargeNotices: async () => null, setupEmails: async () => null }).runSweep()
    expect(runtimeFinish.calls - before).toBe(2)
  })

  it('retries the hand-over every hour, and lists an order waiting more than 2 hours in "Needs attention"', async () => {
    const { subscriptions, founding } = services()
    const profileId = member()
    const current = await mandate(profileId, { status: 'active', activated: true, createdAt: new Date(NOW.getTime() - 10 * DAY), paidThroughAt: new Date(NOW.getTime() + 20 * DAY), access: { status: 'active', endsAt: new Date(NOW.getTime() + 23 * DAY) } })
    stopFails = true
    const { orderId, providerOrderId } = await buyLifetime(founding, profileId)
    expect(await lifetimeRow(profileId)).toBeNull()
    const waitingItem = async () => (await needsAttentionRepository.list(clock)).open.filter((item) => item.kind === 'founding_order_waiting' && item.checkoutId === orderId)

    // Two hours on: not yet listed. The job tries again (and fails again).
    clock = new Date(NOW.getTime() + 2 * HOUR)
    await expect(subscriptions.runSweep()).resolves.toMatchObject({ foundingOrdersChecked: 1, foundingOrdersStarted: 0 })
    expect(await waitingItem()).toEqual([])
    // Just over two hours: listed, with the pln_ order and the amount paid.
    clock = new Date(NOW.getTime() + 2 * HOUR + 60_000)
    const [item] = await waitingItem()
    expect(item).toMatchObject({ kind: 'founding_order_waiting', providerSubscriptionId: providerOrderId, amountMinor: FOUNDING_MEMBER_PRICE_MINOR, interval: null, subjectHref: `/admin/users/${profileId}` })
    expect(item!.reason).toContain('2 hours ago')
    const client = { query: async (text: string, values?: readonly unknown[]) => ({ rows: await db.query(text, values) }) }
    await expect(listLifetimeOrdersWaitingTooLong(client as never, { now: clock, olderThanMinutes: 120 })).resolves.toMatchObject([{ order: { id: orderId } }])

    // The next hourly run succeeds: lifetime starts, the auto-pay plan is stopped, the item leaves the list.
    stopFails = false
    clock = new Date(NOW.getTime() + 3 * HOUR)
    await expect(subscriptions.runSweep()).resolves.toMatchObject({ foundingOrdersChecked: 1, foundingOrdersStarted: 1 })
    await expectLifetimeUntouched(profileId, providerOrderId)
    expect((await checkoutRow(current.id)).status).toBe('cancelled')
    expect(await waitingItem()).toEqual([])
    await expect(subscriptions.runSweep()).resolves.toMatchObject({ foundingOrdersChecked: 0 })
  })
})
