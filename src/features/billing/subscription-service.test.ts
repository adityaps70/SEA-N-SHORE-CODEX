import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { DatabaseQueryClient } from '@/lib/db/client'
import { PaymentProviderError, PaymentVerificationError } from '@/features/payments/types'
import { CashfreeSubscriptionsError, type CashfreeSubscriptionsClient } from './cashfree-subscriptions'
import {
  BILLING_ATTENTION_LOG,
  CHARGE_WHILE_LIFETIME_PLAN,
  CURRENT_ACCESS_STATUSES,
  EARLIER_PAYMENT_NOT_KEPT,
  isSetAsideForEarlierPayment,
  LIFETIME_PLAN_MANDATE_CANCEL_FAILED,
  LIFETIME_PLAN_MANDATE_CLOSED,
  SET_ASIDE_FOR_EARLIER_PAYMENT,
  type CheckoutRecord,
} from './subscription-types'
import type { SubscriptionRepository } from './subscription-repository'
import {
  AlreadySubscribedError,
  BillingGatewayError,
  BillingNotConfiguredError,
  ContactDetailsRequiredError,
  CouponRefusedError,
  createSubscriptionService,
  FoundingMemberOrderOpenError,
  NothingToCancelError,
  PlanChangeNotNowError,
  PlanPriceUnavailableError,
} from './subscription-service'
import { createMemoryBillingStore, testPrice } from './testing/memory-billing-store'
import { createMemoryCouponGate } from './testing/memory-coupon-gate'
import { SITE_SETTING_DEFAULTS, type PlanTrials2027 } from '@/features/site-settings/schemas'
import { closeTrialRecord, TrialNotAvailableError } from './trials'
import { buildPlanBillingView } from './billing-view'
import { createPaymentHistoryRepository, paymentHistoryRows } from './payment-history'

const config = { clientId: 'TEST10123456789', clientSecret: 'cfsk_ma_test_secret', environment: 'sandbox' as const, international: false }
const profileId = '33333333-3333-4333-8333-333333333333'
const subject = { kind: 'profile' as const, profileId }
const monthly = testPrice()
const yearly = testPrice({ id: '44444444-4444-4444-8444-444444444444', interval: 'year', amountMinor: 100000 })
// Owner (2 Dec): an admin-only test price, ₹10 charged every day.
const dailyTest = testPrice({ id: '45454545-4545-4545-8545-454545454545', interval: 'day', amountMinor: 1000, adminOnly: true })
const NOW = new Date('2026-10-01T06:00:00.000Z')

function fakeClient(overrides: Partial<CashfreeSubscriptionsClient> = {}) {
  return {
    environment: 'sandbox',
    createPlan: vi.fn(async (input: { planId: string }) => ({ planId: input.planId })),
    createSubscription: vi.fn(async (input: { subscriptionId: string }) => ({
      subscriptionId: input.subscriptionId, cfSubscriptionId: 'cf1', sessionId: 'sub_session_1', status: 'INITIALIZED',
      nextScheduleDate: null, firstChargeTime: null, paymentMethod: null, authorizationStatus: null,
    })),
    getSubscription: vi.fn(async (id: string) => ({
      subscriptionId: id, cfSubscriptionId: 'cf1', sessionId: null, status: 'ACTIVE',
      nextScheduleDate: '2026-10-03T06:00:00.000Z', firstChargeTime: null, paymentMethod: 'upi', authorizationStatus: 'ACTIVE',
    })),
    cancelSubscription: vi.fn(async () => null),
    raiseCharge: vi.fn(async () => ({ cfPaymentId: 'cfp_raised', status: 'PENDING' })),
    listSubscriptionPayments: vi.fn(async () => null),
    cancelSubscriptionPayment: vi.fn(async () => ({ outcome: 'cancelled', status: 'CANCELLED', httpStatus: null, cashfreeCode: null })),
    ...overrides,
  } as unknown as CashfreeSubscriptionsClient & Record<string, ReturnType<typeof vi.fn>>
}

function setup(options: {
  configured?: boolean; phone?: string | null; email?: string | null; client?: ReturnType<typeof fakeClient>; chargeMode?: 'auto' | 'merchant'; mailer?: null; clock?: () => Date; partialDiscountsForMembers?: boolean
  /** Auto-pay free trials: the plan_trials_2027 setting (defaults otherwise), the subject's region, and the store's clock. */
  trialSettings?: Partial<PlanTrials2027>; outsideIndia?: boolean; storeClock?: () => Date
  /** Founding Member review (1 Jan 2027): the member's Founding Member order, and the hourly finishing of waiting orders. */
  foundingMemberOrder?: 'open' | 'paid' | null; finishFoundingMemberOrders?: () => Promise<{ checked: number; started: number }>
} = {}) {
  const memory = createMemoryBillingStore(options.storeClock ?? (() => NOW))
  const couponGate = createMemoryCouponGate(memory.checkouts, () => NOW)
  const deliveries = new Set<string>()
  const prices = [monthly, yearly, dailyTest].map((price) => ({ ...price }))
  const client = options.client ?? fakeClient()
  const tx = {
    async query(text: string, values?: readonly unknown[]) {
      if (text.includes('payment_webhook_events')) {
        const key = `${values?.[0]}:${values?.[1]}`
        if (deliveries.has(key)) return { rows: [] }
        deliveries.add(key)
        return { rows: [{ provider_event_id: values?.[1] }] }
      }
      throw new Error(`unexpected query: ${text.slice(0, 60)}`)
    },
  }
  const checkoutsOf = () => [...memory.checkouts.values()]
  const noticesSent = new Set<string>()
  const setupSent = new Set<string>()
  const mailer = vi.fn(async (input: { to: string; subject: string; text: string; html: string; idempotencyKey: string }) => Boolean(input.to))
  const setupMailer = vi.fn(async (input: { to: string; subject: string; text: string; html: string; idempotencyKey: string; category?: string }) => Boolean(input.to))
  const repository = {
    // The real query's rule: an admin-only test price only with includeAdminOnly.
    getActivePrice: vi.fn(async (plan: string, interval: string, options: { includeAdminOnly?: boolean } = {}) =>
      prices.find((price) => price.planCode === plan && price.interval === interval && price.active && (!price.adminOnly || options.includeAdminOnly)) ?? null),
    markPlanCreated: vi.fn(async (priceId: string, planId: string, environment: 'sandbox' | 'production') => {
      const price = prices.find((entry) => entry.id === priceId)!
      price.providerPlanId = planId
      price.providerEnvironment = environment
    }),
    getSubjectBilling: vi.fn(async (target: typeof subject, now: Date) => {
      const rows = [...memory.access.values()].filter((row) => row.subject.kind === 'profile' && target.kind === 'profile' && row.subject.profileId === target.profileId)
      const current = rows.find((row) => CURRENT_ACCESS_STATUSES.includes(row.status) && (!row.periodEndsAt || Date.parse(row.periodEndsAt) > now.getTime())) ?? null
      const access = current ?? rows[0] ?? null
      const checkout = access?.providerSubscriptionId ? checkoutsOf().find((row) => row.providerSubscriptionId === access.providerSubscriptionId) ?? null : null
      return { access, accessIsCurrent: Boolean(current), checkout, pendingCheckout: null, payments: [] }
    }),
    // Same subject, as the real query (subscription-repository.ts) filters by profile_id or company_id.
    findReusableCheckout: vi.fn(async (target: typeof subject, priceId: string, environment: string, since: Date) => checkoutsOf().find((row) => JSON.stringify(row.subject) === JSON.stringify(target) && row.planPriceId === priceId && row.environment === environment && row.status === 'created' && row.sessionId && Date.parse(row.createdAt) > since.getTime()) ?? null),
    getCheckout: vi.fn(async (id: string) => memory.checkouts.get(id) ?? null),
    getCheckoutByProviderSubscriptionId: vi.fn(async (id: string) => checkoutsOf().find((row) => row.providerSubscriptionId === id) ?? null),
    listCheckoutsToReconcile: vi.fn(async () => checkoutsOf().filter((row) => ['created', 'pending_approval', 'active', 'on_hold', 'replaced'].includes(row.status))),
    listChargesDue: vi.fn(async () => checkoutsOf().filter((row) => row.status === 'active' && row.nextChargeAt).map((checkout) => ({ checkout, paidCycles: 1 }))),
    // Founding Member review (1 Jan 2027): the real query's rule (subscription-repository.ts listLifetimeMembersWithOpenMandates).
    listLifetimeMembersWithOpenMandates: vi.fn(async (at: Date) => {
      const lifetime = [...memory.access.values()].filter((row) => row.billingProvider === 'lifetime' && CURRENT_ACCESS_STATUSES.includes(row.status)
        && (!row.periodEndsAt || Date.parse(row.periodEndsAt) > at.getTime()) && row.subject.kind === 'profile')
      return lifetime
        .filter((row) => checkoutsOf().some((checkout) => JSON.stringify(checkout.subject) === JSON.stringify(row.subject) && ['created', 'pending_approval', 'active', 'on_hold', 'paused'].includes(checkout.status)))
        .map((row) => row.subject)
    }),
    // Plan coupons, Part B: the advance notices (the SQL versions are in subscription-repository.ts).
    listChargeNoticesDue: vi.fn(async (at: Date) => [...memory.payments.values()]
      .filter((payment) => {
        const checkout = memory.checkouts.get(payment.checkoutId)
        return checkout?.chargeMode === 'merchant' && ['active', 'on_hold'].includes(checkout.status) && payment.paymentType === 'CHARGE'
          && payment.status === 'pending' && !noticesSent.has(payment.id) && !['RAISING', 'RAISE_ERROR'].includes(payment.rawStatus ?? '')
          && Date.parse(payment.scheduledFor ?? '') > at.getTime()
      })
      .map((payment) => ({ checkout: memory.checkouts.get(payment.checkoutId)!, payment }))),
    // Round 2 live test (6 Dec): the real query's rule (subscription-repository.ts listStrandedCharges).
    listStrandedCharges: vi.fn(async (at: Date) => [...memory.payments.values()]
      .filter((payment) => {
        const checkout = memory.checkouts.get(payment.checkoutId)
        return checkout && !['created', 'pending_approval', 'active', 'on_hold', 'paused'].includes(checkout.status)
          && payment.paymentType === 'CHARGE' && payment.status === 'pending' && !payment.cfPaymentId
          && (payment.rawStatus === 'RAISE_ERROR' || (payment.rawStatus === 'RAISING' && Date.parse(payment.updatedAt) < at.getTime() - 3600_000))
      })),
    // Live Cashfree test (Dec): the real queries' rules (subscription-repository.ts listRaisedPendingCharges and
    // listRaisedChargesOnClosedMandates).
    listRaisedPendingCharges: vi.fn(async (checkoutId: string, options: { merchantOnly?: boolean } = {}) => [...memory.payments.values()]
      .filter((payment) => (!(options.merchantOnly ?? true) || memory.checkouts.get(payment.checkoutId)?.chargeMode === 'merchant') && payment.checkoutId === checkoutId
        && payment.paymentType === 'CHARGE' && payment.status === 'pending' && !['RAISING', 'RAISE_ERROR'].includes(payment.rawStatus ?? '') && payment.scheduledFor)
      .sort((a, b) => Date.parse(a.scheduledFor!) - Date.parse(b.scheduledFor!))),
    listRaisedChargesOnClosedMandates: vi.fn(async (at: Date, _limit?: number, options: { merchantOnly?: boolean } = {}) => [...memory.payments.values()]
      .filter((payment) => {
        const checkout = memory.checkouts.get(payment.checkoutId)
        return checkout && (!(options.merchantOnly ?? true) || checkout.chargeMode === 'merchant') && ['cancelled', 'ended', 'replaced'].includes(checkout.status)
          && payment.paymentType === 'CHARGE' && payment.status === 'pending' && !['RAISING', 'RAISE_ERROR'].includes(payment.rawStatus ?? '')
          && Date.parse(payment.scheduledFor ?? '') > at.getTime()
      })
      .map((payment) => ({ checkout: memory.checkouts.get(payment.checkoutId)!, payment }))),
    markChargeNoticeSent: vi.fn(async (paymentId: string) => {
      if (noticesSent.has(paymentId)) return false
      noticesSent.add(paymentId)
      return true
    }),
    listChargeNoticeRecipients: vi.fn(async () => [{ profileId, email: 'meera@example.com' }]),
    // Owner (7 Dec): the "auto-pay is set up" email; the real query's rule (subscription-repository.ts listSetupEmailsDue).
    listSetupEmailsDue: vi.fn(async (at: Date) => checkoutsOf()
      .filter((row) => ['active', 'on_hold'].includes(row.status) && row.activatedAt && !setupSent.has(row.id)
        && Date.parse(row.activatedAt) > at.getTime() - 7 * 86_400_000)
      .map((checkout) => {
        const charges = [...memory.payments.values()].filter((payment) => payment.checkoutId === checkout.id && payment.paymentType === 'CHARGE')
        const first = (status: string, pick: (payment: (typeof charges)[number]) => string | null) => charges
          .filter((payment) => payment.status === status).map(pick).filter((value): value is string => Boolean(value)).sort()[0] ?? null
        // Owner (31 Dec): the real query's rule: the checkout_created audit row carries the first charge date sent.
        const firstChargeSent = memory.audits.some((entry) => entry.subjectId === checkout.id && entry.action === 'checkout_created' && Boolean(entry.details?.firstChargeTimeSent))
        return { checkout, firstScheduledFor: first('pending', (payment) => payment.scheduledFor), firstPaidAt: first('success', (payment) => payment.paidAt ?? payment.createdAt), firstChargeSent }
      })),
    markSetupEmailSent: vi.fn(async (checkoutId: string) => {
      if (setupSent.has(checkoutId)) return false
      setupSent.add(checkoutId)
      return true
    }),
  }
  let ids = 0
  const log = vi.fn()
  const syncVisibility = vi.fn(async () => ({ hidden: 0, restored: 0 }))
  const trialSweep = vi.fn(async () => ({ closed: 0, reminders: 0, failures: 0 }))
  const service = createSubscriptionService({
    syncVisibility,
    trialSweep,
    coupons: couponGate.gate,
    chargeNotices: async () => (options.mailer === null ? null : mailer),
    setupEmails: async () => (options.mailer === null ? null : setupMailer),
    // Owner (2 Dec): the admin switch; the Part B member tests below run with it on, and its own tests set it.
    partialDiscountsForMembers: async () => options.partialDiscountsForMembers ?? true,
    trialSettings: async () => ({ ...SITE_SETTING_DEFAULTS.plan_trials_2027, ...options.trialSettings }),
    subjectOutsideIndia: async () => options.outsideIndia ?? false,
    foundingMemberOrder: async () => options.foundingMemberOrder ?? null,
    finishFoundingMemberOrders: options.finishFoundingMemberOrders ?? (async () => ({ checked: 0, started: 0 })),
    loadConfig: async () => (options.configured === false ? null : config),
    createClient: () => client,
    repository: repository as unknown as SubscriptionRepository,
    transaction: async (fn) => fn(tx as unknown as DatabaseQueryClient),
    storeFor: () => memory.store,
    loadCustomer: async (user, typed) => ({
      customer: { id: user.id, email: options.email === undefined ? 'meera@example.com' : options.email, phone: typed ? '+919876543210' : options.phone === undefined ? '+919876543210' : options.phone, name: 'Meera Rao' },
      invalidPhone: typed === 'bad',
    }),
    siteUrl: () => 'https://seanshore.example',
    now: options.clock ?? (() => NOW),
    chargeMode: () => options.chargeMode ?? 'auto',
    paymentMethods: () => ['upi', 'card', 'enach'],
    newId: () => `0f7e5b1c-1111-4111-8111-${String(++ids).padStart(12, '0')}`,
    log,
  })
  return { service, memory, client, repository, prices, log, syncVisibility, trialSweep, couponGate, mailer, setupMailer, noticesSent }
}

function signed(body: unknown, secret = config.clientSecret) {
  const rawBody = JSON.stringify(body)
  const timestamp = '1785401067911'
  const signature = createHmac('sha256', secret).update(timestamp + rawBody).digest('base64')
  const headers = new Headers({ 'x-webhook-timestamp': timestamp, 'x-webhook-signature': signature })
  return { rawBody, headers }
}

function statusWebhook(subscriptionId: string, status: string, eventTime = '2026-10-01T11:40:00+05:30') {
  return {
    data: {
      subscription_details: { subscription_id: subscriptionId, cf_subscription_id: 'cf1', subscription_status: status, next_schedule_date: '2026-10-03T11:30:00+05:30' },
      authorization_details: { authorization_status: status === 'ACTIVE' ? 'ACTIVE' : 'PENDING', payment_method: 'upi' },
    },
    event_time: eventTime,
    type: 'SUBSCRIPTION_STATUS_CHANGED',
  }
}

async function startMonthly(service: ReturnType<typeof setup>['service']) {
  return service.startCheckout({ subject, actor: { id: profileId, email: 'meera@example.com' }, interval: 'month' })
}

describe('starting auto-pay', () => {
  it('creates the Cashfree plan once, saves the mandate before calling Cashfree and returns the session', async () => {
    const { service, client, memory, repository } = setup()
    const started = await startMonthly(service)
    expect(started).toMatchObject({ subscriptionSessionId: 'sub_session_1', mode: 'sandbox', amountMinor: 10000, interval: 'month', startsAt: null, firstChargeAt: '2026-10-02T06:15:00.000Z' })
    expect(client.createPlan).toHaveBeenCalledTimes(1)
    expect(repository.markPlanCreated).toHaveBeenCalledWith(monthly.id, `snsp_${monthly.id.replace(/-/g, '')}`, 'sandbox')
    const subscriptionInput = (client.createSubscription as ReturnType<typeof vi.fn>).mock.calls[0]![0]
    expect(subscriptionInput).toMatchObject({
      subscriptionId: `snss_${started.checkoutId.replace(/-/g, '')}`,
      planId: `snsp_${monthly.id.replace(/-/g, '')}`,
      customer: { name: 'Meera Rao', email: 'meera@example.com', phoneE164: '+919876543210' },
      returnUrl: `https://seanshore.example/api/billing/cashfree/return?checkout=${started.checkoutId}`,
      // Owner (31 Dec): a plain purchase always sends its first charge date (11:30 IST: T+1).
      firstChargeAt: new Date('2026-10-02T06:15:00.000Z'),
    })
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'created', sessionId: 'sub_session_1', cfSubscriptionId: 'cf1' })
    expect(memory.audits.some((entry) => entry.action === 'checkout_created')).toBe(true)

    // A double click reopens the same Cashfree session; the plan is not created again.
    const again = await startMonthly(service)
    expect(again.checkoutId).toBe(started.checkoutId)
    expect(client.createSubscription).toHaveBeenCalledTimes(1)
    expect(client.createPlan).toHaveBeenCalledTimes(1)
  })

  it('stays off with a clear error when Cashfree is not set up', async () => {
    const { service, client } = setup({ configured: false })
    await expect(startMonthly(service)).rejects.toBeInstanceOf(BillingNotConfiguredError)
    expect(client.createSubscription).not.toHaveBeenCalled()
  })

  it('asks for a mobile number and email when they are missing, and rejects bad ones', async () => {
    const noPhone = setup({ phone: null, email: null })
    await expect(startMonthly(noPhone.service)).rejects.toMatchObject({ missing: { phone: true, email: true } })
    const badEmail = setup()
    await expect(badEmail.service.startCheckout({ subject, actor: { id: profileId, email: null }, interval: 'month', typedEmail: 'not-an-email' }))
      .rejects.toMatchObject({ invalid: { phone: false, email: true } })
    const badPhone = setup()
    await expect(badPhone.service.startCheckout({ subject, actor: { id: profileId, email: 'a@b.co' }, interval: 'month', typedPhone: 'bad' }))
      .rejects.toBeInstanceOf(ContactDetailsRequiredError)
    expect(noPhone.client.createSubscription).not.toHaveBeenCalled()
  })

  it('refuses a second mandate for a plan that is already renewing', async () => {
    const { service, memory } = setup()
    const checkout = memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-20T00:00:00.000Z' })
    memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-23T00:00:00.000Z', cancelAtPeriodEnd: false })
    await expect(startMonthly(service)).rejects.toBeInstanceOf(AlreadySubscribedError)
  })

  it('schedules a switch to yearly for the end of the paid month', async () => {
    const { service, memory, client } = setup()
    const checkout = memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-20T00:00:00.000Z' })
    memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-23T00:00:00.000Z', cancelAtPeriodEnd: false })
    const started = await service.startCheckout({ subject, actor: { id: profileId, email: 'meera@example.com' }, interval: 'year' })
    expect(started.startsAt).toBe('2026-10-20T00:00:00.000Z')
    expect((client.createSubscription as ReturnType<typeof vi.fn>).mock.calls[0]![0].firstChargeAt).toEqual(new Date('2026-10-20T00:00:00.000Z'))
    expect(memory.checkouts.get(started.checkoutId)?.replacesCheckoutId).toBe(checkout.id)
  })

  it('schedules the first charge for the day a free trial ends, and never before', async () => {
    const { service, memory, client } = setup()
    memory.seedAccess({ subject, planCode: 'creator_pro', status: 'trialing', billingProvider: 'trial', providerSubscriptionId: 'trial_t1', periodStartedAt: NOW.toISOString(), periodEndsAt: '2027-01-01T06:00:00.000Z', cancelAtPeriodEnd: false })
    const started = await service.startCheckout({ subject, actor: { id: profileId, email: 'meera@example.com' }, interval: 'year' })
    expect(started.startsAt).toBe('2027-01-01T06:00:00.000Z')
    expect((client.createSubscription as ReturnType<typeof vi.fn>).mock.calls[0]![0].firstChargeAt).toEqual(new Date('2027-01-01T06:00:00.000Z'))
    expect(memory.checkouts.get(started.checkoutId)?.replacesCheckoutId).toBeNull()

    // With less than the pre-debit notice left, the charge waits that notice out instead of happening now.
    const late = setup()
    late.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'trialing', billingProvider: 'trial', providerSubscriptionId: 'trial_t2', periodStartedAt: NOW.toISOString(), periodEndsAt: new Date(NOW.getTime() + 2 * 60 * 60_000).toISOString(), cancelAtPeriodEnd: false })
    const soon = await late.service.startCheckout({ subject, actor: { id: profileId, email: 'meera@example.com' }, interval: 'month' })
    expect(Date.parse(soon.startsAt!)).toBe(NOW.getTime() + 26 * 60 * 60_000)
  })

  it('sells the half-yearly Organization Pro price as a 6 × MONTH Cashfree plan', async () => {
    const { service, client, prices } = setup()
    const company = { kind: 'company' as const, companyId: '55555555-5555-4555-8555-555555555555' }
    prices.push(testPrice({ id: '66666666-6666-4666-8666-666666666666', planCode: 'organization_pro', interval: 'half_year', amountMinor: 1000000 }))
    const started = await service.startCheckout({ subject: company, actor: { id: profileId, email: 'meera@example.com' }, interval: 'half_year' })
    expect(started).toMatchObject({ amountMinor: 1000000, interval: 'half_year' })
    expect(client.createPlan).toHaveBeenCalledWith(expect.objectContaining({ interval: 'half_year', amountMinor: 1000000, name: 'Organization Pro half-yearly' }))
    expect((client.createSubscription as ReturnType<typeof vi.fn>).mock.calls[0]![0].note).toBe('Organization Pro (half-yearly)')
  })

  it('marks the mandate failed and explains when Cashfree refuses it', async () => {
    const client = fakeClient({ createSubscription: vi.fn(async () => { throw new PaymentProviderError('provider_request_failed', 400, 'customer_phone is invalid') }) as never })
    const { service, memory } = setup({ client })
    await expect(startMonthly(service)).rejects.toMatchObject({ invalid: { phone: true } })
    const [checkout] = [...memory.checkouts.values()]
    expect(checkout).toMatchObject({ status: 'failed', failureReason: 'customer_phone is invalid' })

    const down = setup({ client: fakeClient({ createSubscription: vi.fn(async () => { throw new PaymentProviderError('provider_unreachable') }) as never }) })
    await expect(startMonthly(down.service)).rejects.toBeInstanceOf(BillingGatewayError)
    await expect(startMonthly(down.service)).rejects.toMatchObject({ reason: 'gateway_error' })
  })

  it('reports "Subscriptions not enabled" when Cashfree refuses to create the plan, and logs the details', async () => {
    const client = fakeClient({ createPlan: vi.fn(async () => { throw new CashfreeSubscriptionsError(400, 'Profile is inactive', 'request_failed', 'invalid_request_error') }) as never })
    const { service, memory, log } = setup({ client })
    await expect(startMonthly(service)).rejects.toMatchObject({ reason: 'subscriptions_unavailable' })
    expect(memory.checkouts.size).toBe(0)
    expect(client.createSubscription).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith('billing_plan_create_failed', expect.objectContaining({
      httpStatus: 400,
      cashfreeCode: 'request_failed',
      cashfreeType: 'invalid_request_error',
      cashfreeMessage: 'Profile is inactive',
      subscriptionsEnabled: false,
    }))
    expect(JSON.stringify(log.mock.calls)).not.toContain(config.clientSecret)
  })

  it('reports "Subscriptions not enabled" when the mandate create is refused for the same reason', async () => {
    const client = fakeClient({ createSubscription: vi.fn(async () => { throw new CashfreeSubscriptionsError(403, 'Subscription is not enabled for this merchant', null, null) }) as never })
    const { service } = setup({ client })
    await expect(startMonthly(service)).rejects.toMatchObject({ reason: 'subscriptions_unavailable' })
  })
})

describe('confirming with Cashfree', () => {
  it('applies the GET /subscriptions answer and rate-limits browser checks', async () => {
    const { service, client } = setup()
    const started = await startMonthly(service)
    const refreshed = await service.refreshCheckout(started.checkoutId)
    expect(refreshed).toMatchObject({ status: 'active', paymentMethod: 'upi' })
    await service.refreshCheckout(started.checkoutId)
    expect(client.getSubscription).toHaveBeenCalledTimes(1)
    await service.refreshCheckout(started.checkoutId, { force: true })
    expect(client.getSubscription).toHaveBeenCalledTimes(2)
  })

  it('cancels a replaced mandate at Cashfree after the new one is approved', async () => {
    const { service, memory, client } = setup()
    const old = memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-20T00:00:00.000Z' })
    memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: old.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-23T00:00:00.000Z', cancelAtPeriodEnd: false })
    const started = await service.startCheckout({ subject, actor: { id: profileId, email: 'meera@example.com' }, interval: 'year' })
    await service.refreshCheckout(started.checkoutId, { force: true })
    expect(client.cancelSubscription).toHaveBeenCalledWith(old.providerSubscriptionId)
    expect(memory.checkouts.get(old.id)).toMatchObject({ status: 'replaced', providerStatus: 'CANCELLED' })
    expect(memory.currentRows(subject)).toHaveLength(1)
  })
})

describe('starting again on an unfinished setup (owner 30 Nov)', () => {
  const pendingClient = () => fakeClient({
    getSubscription: vi.fn(async (id: string) => ({
      subscriptionId: id, cfSubscriptionId: 'cf1', sessionId: null, status: 'INITIALIZED',
      nextScheduleDate: null, firstChargeTime: null, paymentMethod: null, authorizationStatus: 'INITIALIZED',
    })),
  } as Partial<CashfreeSubscriptionsClient>)
  const idOf = (checkoutId: string) => `snss_${checkoutId.replace(/-/g, '')}`
  const charge = (subscriptionId: string, paymentId: string) => signed({
    data: { subscription_id: subscriptionId, payment_id: paymentId, cf_payment_id: `cf_${paymentId}`, payment_type: 'CHARGE', payment_amount: 100, payment_currency: 'INR', payment_status: 'SUCCESS', payment_initiated_date: '2026-10-01T12:30:00+05:30' },
    event_time: '2026-10-01T12:31:00+05:30',
    type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
  })

  it('cancels the old mandate at Cashfree and here; a late approval or charge on it never makes a second plan or takes over the new one', async () => {
    const client = pendingClient()
    const { service, memory } = setup({ client })
    const old = await startMonthly(service)
    await expect(service.restartCheckout({ checkoutId: old.checkoutId, actorProfileId: profileId })).resolves.toMatchObject({ outcome: 'cancelled' })
    expect(client.cancelSubscription).toHaveBeenCalledWith(idOf(old.checkoutId))
    expect(memory.checkouts.get(old.checkoutId)).toMatchObject({ status: 'cancelled' })

    // The new checkout is a new mandate, not the cancelled one reopened.
    const fresh = await startMonthly(service)
    expect(fresh.checkoutId).not.toBe(old.checkoutId)
    await service.handleWebhook(signed(statusWebhook(idOf(fresh.checkoutId), 'ACTIVE')))
    expect(memory.currentRows(subject)).toEqual([expect.objectContaining({ providerSubscriptionId: idOf(fresh.checkoutId) })])

    // The member approves the old Cashfree window late: ignored.
    await expect(service.handleWebhook(signed(statusWebhook(idOf(old.checkoutId), 'ACTIVE', '2026-10-01T12:00:00+05:30')))).resolves.toMatchObject({ status: 'handled', changed: false })
    // ...and Cashfree charges it anyway: kept for a refund review, no second plan, the new mandate untouched.
    await service.handleWebhook(charge(idOf(old.checkoutId), 'late1'))
    expect(memory.currentRows(subject)).toEqual([expect.objectContaining({ providerSubscriptionId: idOf(fresh.checkoutId) })])
    expect(memory.checkouts.get(fresh.checkoutId)).toMatchObject({ status: 'active' })
    expect(memory.checkouts.get(old.checkoutId)).toMatchObject({ status: 'cancelled' })
    expect(memory.audits.some((entry) => entry.action === 'charge_on_closed_mandate')).toBe(true)
    expect(client.cancelSubscription).not.toHaveBeenCalledWith(idOf(fresh.checkoutId))
  })

  it('a late charge on the cancelled mandate before the new one is approved still starts no plan', async () => {
    const { service, memory } = setup({ client: pendingClient() })
    const old = await startMonthly(service)
    await service.restartCheckout({ checkoutId: old.checkoutId, actorProfileId: profileId })
    await service.handleWebhook(charge(idOf(old.checkoutId), 'late2'))
    expect(memory.currentRows(subject)).toHaveLength(0)
  })

  it('cancels nothing when the member had approved after all, or the bank is still reviewing', async () => {
    const approved = setup()
    const started = await startMonthly(approved.service)
    await expect(approved.service.restartCheckout({ checkoutId: started.checkoutId, actorProfileId: profileId })).resolves.toMatchObject({ outcome: 'active' })
    expect(approved.client.cancelSubscription).not.toHaveBeenCalled()
    expect(approved.memory.currentRows(subject)).toHaveLength(1)

    const reviewing = setup({ client: fakeClient({
      getSubscription: vi.fn(async (id: string) => ({
        subscriptionId: id, cfSubscriptionId: 'cf1', sessionId: null, status: 'BANK_APPROVAL_PENDING',
        nextScheduleDate: null, firstChargeTime: null, paymentMethod: 'enach', authorizationStatus: 'PENDING',
      })),
    } as Partial<CashfreeSubscriptionsClient>) })
    const waiting = await startMonthly(reviewing.service)
    await expect(reviewing.service.restartCheckout({ checkoutId: waiting.checkoutId, actorProfileId: profileId })).resolves.toMatchObject({ outcome: 'pending_approval' })
    expect(reviewing.client.cancelSubscription).not.toHaveBeenCalled()
  })

  it('changes nothing when Cashfree does not confirm the cancellation', async () => {
    const client = pendingClient()
    client.cancelSubscription = vi.fn(async () => { throw new PaymentProviderError('provider_request_failed', 502, 'timeout') }) as never
    const { service, memory } = setup({ client })
    const old = await startMonthly(service)
    await expect(service.restartCheckout({ checkoutId: old.checkoutId, actorProfileId: profileId })).rejects.toBeInstanceOf(BillingGatewayError)
    expect(memory.checkouts.get(old.checkoutId)).toMatchObject({ status: 'created' })
  })

  it('does not ask Cashfree to cancel an expired link, and closes it here', async () => {
    const client = fakeClient({
      getSubscription: vi.fn(async (id: string) => ({
        subscriptionId: id, cfSubscriptionId: 'cf1', sessionId: null, status: 'LINK_EXPIRED',
        nextScheduleDate: null, firstChargeTime: null, paymentMethod: null, authorizationStatus: null,
      })),
    } as Partial<CashfreeSubscriptionsClient>)
    const { service, memory } = setup({ client })
    const old = await startMonthly(service)
    await expect(service.restartCheckout({ checkoutId: old.checkoutId, actorProfileId: profileId })).resolves.toMatchObject({ outcome: 'cancelled' })
    expect(client.cancelSubscription).not.toHaveBeenCalled()
    expect(memory.checkouts.get(old.checkoutId)).toMatchObject({ status: 'cancelled' })
  })
})

describe('plan coupons, Part A (owner 30 Nov)', () => {
  const actor = { id: profileId, email: 'meera@example.com' }
  const firstChargeAt = (client: ReturnType<typeof fakeClient>, call = 0) => (client.createSubscription as ReturnType<typeof vi.fn>).mock.calls[call]![0].firstChargeAt as Date | null
  const activate = (service: ReturnType<typeof setup>['service'], checkoutId: string) =>
    service.handleWebhook(signed(statusWebhook(`snss_${checkoutId.replace(/-/g, '')}`, 'ACTIVE')))

  it('free extra months move the first payment later, record the use, and the preview shows the same date and price', async () => {
    const { service, client, couponGate, memory } = setup()
    couponGate.add({ code: 'WELCOME3', freeMonths: 3 })
    const preview = await service.previewCoupon({ subject, interval: 'month', code: ' welcome3 ' })
    expect(preview).toMatchObject({ ok: true, firstChargeAt: '2027-01-01T06:00:00.000Z', terms: { code: 'WELCOME3', label: '3 extra months free', amountMinor: 10000 } })

    const started = await service.startCheckout({ subject, actor, interval: 'month', couponCode: 'welcome3' })
    expect(started).toMatchObject({ startsAt: '2027-01-01T06:00:00.000Z', amountMinor: 10000, coupon: { code: 'WELCOME3', label: '3 extra months free', freeUntil: '2027-01-01T06:00:00.000Z' } })
    // The price shown is the price charged: the same date, and the plan price (unchanged) from then on.
    expect(preview.ok && preview.firstChargeAt).toBe(started.startsAt)
    expect(firstChargeAt(client)).toEqual(new Date('2027-01-01T06:00:00.000Z'))
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ couponFreeUntil: '2027-01-01T06:00:00.000Z', amountMinor: 10000 })
    expect(couponGate.redemptions).toEqual([expect.objectContaining({ code: 'WELCOME3', checkoutId: started.checkoutId, baseAmountMinor: 10000 })])
    expect(couponGate.locked).toEqual(['WELCOME3'])

    // Approved: the member has the plan until the first payment.
    await activate(service, started.checkoutId)
    const [row] = memory.currentRows(subject)
    expect(Date.parse(row!.periodEndsAt!)).toBeGreaterThanOrEqual(Date.parse('2027-01-01T06:00:00.000Z'))
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ paidThroughAt: '2027-01-01T06:00:00.000Z', nextChargeAt: '2027-01-01T06:00:00.000Z' })
  })

  it('after a free trial, the coupon covers the first paid periods after the trial, with no gap in access', async () => {
    const { service, client, couponGate, memory } = setup()
    memory.seedAccess({ subject, planCode: 'creator_pro', status: 'trialing', billingProvider: 'trial', providerSubscriptionId: 'trial_t1', periodStartedAt: NOW.toISOString(), periodEndsAt: '2027-01-01T06:00:00.000Z', cancelAtPeriodEnd: false })
    couponGate.add({ code: 'YEARFREE', discountKind: 'percent', percentOff: 100, freeMonths: null, periods: 1 })
    const started = await service.startCheckout({ subject, actor, interval: 'year', couponCode: 'YEARFREE' })
    // Trial ends 1 Jan 2027; the first yearly payment is free, so the first charge is a year later.
    expect(started.startsAt).toBe('2028-01-01T06:00:00.000Z')
    expect(firstChargeAt(client)).toEqual(new Date('2028-01-01T06:00:00.000Z'))
    expect(started.coupon?.label).toBe('First yearly payment free')

    await activate(service, started.checkoutId)
    const [row] = memory.currentRows(subject)
    // Without the coupon fix, access would stop at the trial's end (1 Jan 2027).
    expect(Date.parse(row!.periodEndsAt!)).toBeGreaterThanOrEqual(Date.parse('2028-01-01T06:00:00.000Z'))
    expect(row).toMatchObject({ billingProvider: 'cashfree', providerSubscriptionId: `snss_${started.checkoutId.replace(/-/g, '')}` })
  })

  it('the first payment after the free time pays the first period from the end of the free time', async () => {
    const { service, couponGate, memory } = setup()
    couponGate.add({ code: 'WELCOME3', freeMonths: 3 })
    const started = await service.startCheckout({ subject, actor, interval: 'month', couponCode: 'WELCOME3' })
    await activate(service, started.checkoutId)
    await service.handleWebhook(signed({
      data: { subscription_id: `snss_${started.checkoutId.replace(/-/g, '')}`, payment_id: 'p1', cf_payment_id: '201', payment_type: 'CHARGE', payment_amount: 100, payment_currency: 'INR', payment_status: 'SUCCESS', payment_initiated_date: '2027-01-01T11:30:00+05:30' },
      event_time: '2027-01-01T11:31:00+05:30',
      type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
    }))
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ paidThroughAt: '2027-02-01T06:00:00.000Z' })
  })

  it('refuses a code before anything is set up at Cashfree: unknown, off, dates, plan, interval, a percentage it cannot charge', async () => {
    const cases: Array<[Parameters<ReturnType<typeof setup>['couponGate']['add']>[0], string]> = [
      [{ code: 'OFFCODE', disabledAt: '2026-09-01T00:00:00.000Z' }, 'disabled'],
      [{ code: 'LATER', validFrom: '2026-12-01T00:00:00.000Z' }, 'not_started'],
      [{ code: 'OLDCODE', validUntil: '2026-09-30T00:00:00.000Z' }, 'expired'],
      [{ code: 'ORGONLY', planCodes: ['organization_pro'] }, 'wrong_plan'],
      [{ code: 'YEARONLY', intervals: ['year'] }, 'wrong_interval'],
      // Part B (owner 1 Dec) charges 1–99% (its own tests below); a percentage outside 1–100 is never used.
      [{ code: 'ZERO', discountKind: 'percent', percentOff: 0, freeMonths: null, periods: 3 }, 'not_available_yet'],
    ]
    for (const [coupon, refusal] of cases) {
      const { service, client, couponGate } = setup()
      couponGate.add(coupon)
      await expect(service.startCheckout({ subject, actor, interval: 'month', couponCode: coupon.code })).rejects.toMatchObject({ refusal })
      await expect(service.previewCoupon({ subject, interval: 'month', code: coupon.code })).resolves.toEqual({ ok: false, refusal })
      expect(client.createSubscription).not.toHaveBeenCalled()
    }
    const { service } = setup()
    await expect(service.startCheckout({ subject, actor, interval: 'month', couponCode: 'NOPE' })).rejects.toBeInstanceOf(CouponRefusedError)
  })

  it('total uses and uses per member stop repeat use; an abandoned setup frees its use again after a day', async () => {
    const { service, client, couponGate, memory } = setup()
    couponGate.add({ code: 'ONCE', perSubjectLimit: 1, usageLimit: 2 })
    const first = await service.startCheckout({ subject, actor, interval: 'month', couponCode: 'ONCE' })
    // A double click reopens the same setup: one use, one Cashfree subscription.
    const again = await service.startCheckout({ subject, actor, interval: 'month', couponCode: 'ONCE' })
    expect(again.checkoutId).toBe(first.checkoutId)
    expect(couponGate.redemptions).toHaveLength(1)
    expect(client.createSubscription).toHaveBeenCalledTimes(1)
    // Approved: the member has used it once, which is the most allowed.
    await activate(service, first.checkoutId)
    await service.cancelAutoRenew({ subject, actorProfileId: profileId })
    await expect(service.previewCoupon({ subject, interval: 'year', code: 'ONCE' })).resolves.toEqual({ ok: false, refusal: 'already_used' })

    // Another member uses the second and last use; a third is refused.
    const other = { kind: 'profile' as const, profileId: '77777777-7777-4777-8777-777777777777' }
    await service.startCheckout({ subject: other, actor: { id: other.profileId, email: 'ravi@example.com' }, interval: 'month', couponCode: 'ONCE' })
    const third = { kind: 'profile' as const, profileId: '88888888-8888-4888-8888-888888888888' }
    await expect(service.startCheckout({ subject: third, actor: { id: third.profileId, email: 'asha@example.com' }, interval: 'month', couponCode: 'ONCE' }))
      .rejects.toMatchObject({ refusal: 'used_up' })

    // The other member's setup was never approved: a day later it no longer counts.
    const stale = [...memory.checkouts.values()].find((row) => row.subject.kind === 'profile' && row.subject.profileId === other.profileId)!
    memory.checkouts.set(stale.id, { ...stale, createdAt: '2026-09-29T06:00:00.000Z' })
    await expect(service.previewCoupon({ subject: third, interval: 'month', code: 'ONCE' })).resolves.toMatchObject({ ok: true })
  })

  it('"new subscribers only" refuses anyone who already had the plan on auto-pay, and allows a trial member', async () => {
    const { service, couponGate, memory } = setup()
    couponGate.add({ code: 'NEWONLY', newSubscribersOnly: true })
    memory.seedAccess({ subject, planCode: 'creator_pro', status: 'trialing', billingProvider: 'trial', providerSubscriptionId: 'trial_t1', periodStartedAt: NOW.toISOString(), periodEndsAt: '2027-01-01T06:00:00.000Z', cancelAtPeriodEnd: false })
    await expect(service.previewCoupon({ subject, interval: 'month', code: 'NEWONLY' })).resolves.toMatchObject({ ok: true })

    const returning = { kind: 'profile' as const, profileId: '99999999-9999-4999-8999-999999999999' }
    const earlier = memory.seedCheckout({ price: monthly, subject: returning, status: 'ended' })
    memory.checkouts.set(earlier.id, { ...earlier, activatedAt: '2026-05-01T06:00:00.000Z' })
    await expect(service.previewCoupon({ subject: returning, interval: 'month', code: 'NEWONLY' })).resolves.toEqual({ ok: false, refusal: 'new_subscribers_only' })
  })

  it('is not used while a paid plan renews (Switch to yearly), and one coupon per subscription', async () => {
    const { service, couponGate, memory } = setup()
    couponGate.add({ code: 'WELCOME3' })
    const checkout = memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-20T00:00:00.000Z' })
    memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-23T00:00:00.000Z', cancelAtPeriodEnd: false })
    await expect(service.startCheckout({ subject, actor, interval: 'year', couponCode: 'WELCOME3' })).rejects.toMatchObject({ refusal: 'not_with_plan_change' })
    expect(couponGate.redemptions).toHaveLength(0)
  })
})

describe('subscription webhooks', () => {
  it('verifies the signature over the raw body before anything else', async () => {
    const { service, memory } = setup()
    const started = await startMonthly(service)
    const body = statusWebhook(`snss_${started.checkoutId.replace(/-/g, '')}`, 'ACTIVE')
    const forged = signed(body, 'wrong_secret')
    await expect(service.handleWebhook(forged)).rejects.toBeInstanceOf(PaymentVerificationError)
    expect(memory.checkouts.get(started.checkoutId)?.status).toBe('created')
  })

  it('activates the plan once per delivery and ignores retries of the same delivery', async () => {
    const { service, memory } = setup()
    const started = await startMonthly(service)
    const delivery = signed(statusWebhook(`snss_${started.checkoutId.replace(/-/g, '')}`, 'ACTIVE'))
    delivery.headers.set('x-idempotency-key', 'idem-1')
    await expect(service.handleWebhook(delivery)).resolves.toMatchObject({ status: 'handled', changed: true, revalidatePaths: ['/settings/billing'] })
    await expect(service.handleWebhook(delivery)).resolves.toMatchObject({ status: 'duplicate' })
    expect(memory.currentRows(subject)).toHaveLength(1)
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'active', paymentMethod: 'upi' })
  })

  it('re-syncs the owner’s plan-gated items after a status change, and a sync failure never blocks the webhook', async () => {
    const { service, syncVisibility, log } = setup()
    const started = await startMonthly(service)
    const subscriptionId = `snss_${started.checkoutId.replace(/-/g, '')}`
    await service.handleWebhook(signed(statusWebhook(subscriptionId, 'ACTIVE')))
    expect(syncVisibility).toHaveBeenCalledWith(subject)

    syncVisibility.mockClear()
    syncVisibility.mockRejectedValueOnce(new Error('column "hidden_for_plan_at" does not exist'))
    await expect(service.handleWebhook(signed(statusWebhook(subscriptionId, 'CANCELLED', '2026-10-01T12:40:00+05:30')))).resolves.toMatchObject({ status: 'handled', changed: true })
    expect(syncVisibility).toHaveBeenCalledWith(subject)
    expect(log).toHaveBeenCalledWith('billing_plan_visibility_sync_failed', expect.objectContaining({ subject: 'profile' }))
  })

  it('records renewal payments and past-due failures from payment webhooks', async () => {
    const { service, memory } = setup()
    const started = await startMonthly(service)
    const subscriptionId = `snss_${started.checkoutId.replace(/-/g, '')}`
    await service.handleWebhook(signed({
      data: { subscription_id: subscriptionId, payment_id: 'p1', cf_payment_id: '101', payment_type: 'CHARGE', payment_amount: 100, payment_currency: 'INR', payment_status: 'SUCCESS', payment_initiated_date: '2026-10-03T11:30:00+05:30' },
      event_time: '2026-10-03T11:31:00+05:30',
      type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
    }))
    expect([...memory.payments.values()]).toEqual([expect.objectContaining({ cfPaymentId: '101', status: 'success', amountMinor: 10000 })])
    expect(memory.currentRows(subject)[0]).toMatchObject({ status: 'active' })

    await service.handleWebhook(signed({
      data: { subscription_id: subscriptionId, payment_id: 'p2', cf_payment_id: '102', payment_type: 'CHARGE', payment_amount: 100, payment_status: 'FAILED', payment_initiated_date: '2026-11-03T11:30:00+05:30', failure_details: { failure_reason: 'Insufficient balance' } },
      event_time: '2026-11-03T11:31:00+05:30',
      type: 'SUBSCRIPTION_PAYMENT_FAILED',
    }))
    expect(memory.currentRows(subject)[0]).toMatchObject({ status: 'past_due' })
  })

  it('acknowledges events for unknown subscriptions and events we do not need', async () => {
    const { service } = setup()
    await expect(service.handleWebhook(signed(statusWebhook('snss_ffffffffffffffffffffffffffffffff', 'ACTIVE')))).resolves.toMatchObject({ status: 'ignored', reason: 'unknown_subscription' })
    await expect(service.handleWebhook(signed({ data: {}, type: 'SUBSCRIPTION_CARD_EXPIRY_REMINDER' }))).resolves.toMatchObject({ status: 'ignored', reason: 'not_needed' })
  })

  it('answers "not set up" when Cashfree keys are missing', async () => {
    const { service } = setup({ configured: false })
    await expect(service.handleWebhook(signed(statusWebhook('snss_x', 'ACTIVE')))).resolves.toBeNull()
  })
})

describe('cancel auto-renew', () => {
  it('cancels at Cashfree first, then keeps access to the paid-through date', async () => {
    const { service, memory, client, syncVisibility } = setup()
    const checkout = memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-20T00:00:00.000Z' })
    memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-23T00:00:00.000Z', cancelAtPeriodEnd: false })
    const result = await service.cancelAutoRenew({ subject, actorProfileId: profileId })
    expect(client.cancelSubscription).toHaveBeenCalledWith(checkout.providerSubscriptionId)
    expect(result.access).toMatchObject({ cancelAtPeriodEnd: true, periodEndsAt: '2026-10-20T00:00:00.000Z', status: 'active' })
    expect(syncVisibility).toHaveBeenCalledWith(subject)
    await expect(service.cancelAutoRenew({ subject, actorProfileId: profileId })).rejects.toBeInstanceOf(NothingToCancelError)
  })

  it('changes nothing when Cashfree does not confirm the cancellation', async () => {
    const client = fakeClient({ cancelSubscription: vi.fn(async () => { throw new PaymentProviderError('provider_unreachable') }) as never })
    const { service, memory } = setup({ client })
    const checkout = memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-20T00:00:00.000Z' })
    const access = memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-23T00:00:00.000Z', cancelAtPeriodEnd: false })
    await expect(service.cancelAutoRenew({ subject, actorProfileId: profileId })).rejects.toBeInstanceOf(BillingGatewayError)
    expect(memory.access.get(access.id)?.cancelAtPeriodEnd).toBe(false)
  })
})

describe('billing job', () => {
  it('expires lapsed plans even when Cashfree is not set up', async () => {
    const { service, memory, syncVisibility } = setup({ configured: false })
    memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: null, providerSubscriptionId: null, periodStartedAt: null, periodEndsAt: '2026-09-30T00:00:00.000Z', cancelAtPeriodEnd: false })
    await expect(service.runSweep()).resolves.toMatchObject({ expired: 1, configured: false })
    // Every owner: hides items of plans that ended by date, restores renewed ones.
    expect(syncVisibility).toHaveBeenCalledWith(null)
  })

  it('in merchant charge mode raises each renewal once, however often it runs', async () => {
    const { service, memory, client } = setup({ chargeMode: 'merchant' })
    const checkout: CheckoutRecord = memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-02T06:00:00.000Z', nextChargeAt: '2026-10-02T06:00:00.000Z' })
    memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-05T06:00:00.000Z', cancelAtPeriodEnd: false })
    const first = await service.runSweep()
    expect(first.chargesRaised).toBe(1)
    await service.runSweep()
    expect(client.raiseCharge).toHaveBeenCalledTimes(1)
    const raised = (client.raiseCharge as ReturnType<typeof vi.fn>).mock.calls[0]![0]
    expect(raised).toMatchObject({ subscriptionId: checkout.providerSubscriptionId, paymentId: `sc${checkout.id.replace(/-/g, '')}2`, amountMinor: 10000 })
    // UPI AutoPay needs a pre-debit notice: never scheduled sooner than ~a day ahead.
    expect(raised.scheduleAt.getTime()).toBeGreaterThanOrEqual(NOW.getTime() + 26 * 3600_000)
    expect([...memory.payments.values()]).toEqual([expect.objectContaining({ providerPaymentId: raised.paymentId, cfPaymentId: 'cfp_raised', status: 'pending' })])
  })

  it('in auto charge mode never raises charges', async () => {
    const { service, memory, client } = setup()
    memory.seedCheckout({ price: monthly, subject, status: 'active', nextChargeAt: '2026-10-02T06:00:00.000Z' })
    await service.runSweep()
    expect(client.raiseCharge).not.toHaveBeenCalled()
  })

  it('keeps going when one mandate cannot be reconciled', async () => {
    const client = fakeClient({ getSubscription: vi.fn(async () => { throw new PaymentProviderError('provider_unreachable') }) as never })
    const { service, memory, log } = setup({ client })
    memory.seedCheckout({ price: monthly, subject })
    memory.seedCheckout({ price: yearly, subject })
    const summary = await service.runSweep()
    expect(summary.failures).toBe(2)
    expect(log).toHaveBeenCalledWith('billing_reconcile_failed', expect.any(Object))
  })

  it('runs the free-trial sweep every time and counts its failures without stopping', async () => {
    const { service, trialSweep } = setup()
    trialSweep.mockResolvedValueOnce({ closed: 2, reminders: 1, failures: 0 })
    await expect(service.runSweep()).resolves.toMatchObject({ trialsClosed: 2, trialReminders: 1, failures: 0 })
    trialSweep.mockRejectedValueOnce(new Error('db down'))
    await expect(service.runSweep()).resolves.toMatchObject({ trialsClosed: 0, trialReminders: 0, failures: 1 })
  })
})

describe('plan coupons, Part B: a percentage off the first payments, charged by Sea N Shore (owner 1 Dec)', () => {
  const actor = { id: profileId, email: 'meera@example.com' }
  const hex = (id: string) => id.replace(/-/g, '')
  const call = (fn: unknown, index = 0) => (fn as ReturnType<typeof vi.fn>).mock.calls[index]![0]
  const twenty = { code: 'TWENTY', discountKind: 'percent' as const, percentOff: 20, freeMonths: null, periods: 3 }

  /** The real query's rule: successful charges per mandate, and only 'merchant' mandates unless asked for every one. */
  function chargesDueFromMemory(context: ReturnType<typeof setup>) {
    context.repository.listChargesDue.mockImplementation((async (_at: Date, _hours: number, _limit: number, options: { merchantOnly?: boolean } = {}) =>
      [...context.memory.checkouts.values()]
        .filter((row) => ['active', 'on_hold'].includes(row.status) && row.nextChargeAt && (!options.merchantOnly || row.chargeMode === 'merchant'))
        .map((checkout) => ({
          checkout,
          paidCycles: [...context.memory.payments.values()].filter((p) => p.checkoutId === checkout.id && p.paymentType === 'CHARGE' && p.status === 'success').length,
        }))) as never)
  }

  function distinctCharges(context: ReturnType<typeof setup>) {
    ;(context.client.raiseCharge as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (input: { paymentId: string }) => ({ cfPaymentId: `cf_${input.paymentId}`, status: 'PENDING' }))
  }

  function seedMerchant(context: ReturnType<typeof setup>, overrides: { couponPayments?: number; paidCycles?: number; nextChargeAt?: string } = {}) {
    const checkout = context.memory.seedCheckout({
      price: monthly, subject, status: 'active', chargeMode: 'merchant', couponAmountMinor: 8000, couponPayments: overrides.couponPayments ?? 3,
      paidThroughAt: '2026-10-02T06:00:00.000Z', nextChargeAt: overrides.nextChargeAt ?? '2026-10-02T06:00:00.000Z',
    })
    context.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-05T06:00:00.000Z', cancelAtPeriodEnd: false })
    for (let cycle = 1; cycle <= (overrides.paidCycles ?? 0); cycle += 1) {
      context.memory.payments.set(`paid-${cycle}`, {
        id: `paid-${cycle}`, checkoutId: checkout.id, subject, providerPaymentId: `sc${hex(checkout.id)}${cycle}`, cfPaymentId: `cfpaid${cycle}`, paymentType: 'CHARGE',
        amountMinor: cycle <= 3 ? 8000 : 10000, currency: 'INR', status: 'success', rawStatus: 'SUCCESS', failureReason: null, periodStart: null, periodEnd: null,
        scheduledFor: null, paidAt: '2026-09-01T06:00:00.000Z', createdAt: '2026-09-01T06:00:00.000Z', updatedAt: '2026-09-01T06:00:00.000Z',
      })
    }
    return checkout
  }

  it('creates the checkout as merchant on a separate ON_DEMAND plan with the ₹1 authorization, storing the discounted price once', async () => {
    const context = setup()
    const { service, client, couponGate, memory, repository } = context
    couponGate.add(twenty)
    const preview = await service.previewCoupon({ subject, interval: 'year', code: 'twenty' })
    // 20% off ₹1,000 a year: ₹800 for each of the first 3 yearly payments; charged after approval (no date yet).
    expect(preview).toEqual({ ok: true, firstChargeAt: null, terms: expect.objectContaining({ amountMinor: 100000, discount: { percentOff: 20, amountMinor: 80000, payments: 3 } }) })

    const started = await service.startCheckout({ subject, actor, interval: 'year', couponCode: 'TWENTY' })
    expect(started).toMatchObject({ chargeMode: 'merchant', couponAmountMinor: 80000, couponPayments: 3, amountMinor: 100000, startsAt: null })
    expect(call(client.createPlan)).toEqual({
      planId: `snsd_${hex(yearly.id)}`, name: 'Creator Pro yearly offer', amountMinor: 100000, interval: 'year', note: 'Sea N Shore Creator Pro with a coupon', planType: 'ON_DEMAND',
    })
    // The PERIODIC plan id on plan_prices is left alone.
    expect(repository.markPlanCreated).not.toHaveBeenCalled()
    expect(call(client.createSubscription)).toMatchObject({ planId: `snsd_${hex(yearly.id)}`, firstChargeAt: null, authorizationOnly: true })
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({
      chargeMode: 'merchant', couponAmountMinor: 80000, couponPayments: 3, couponFreeUntil: null, amountMinor: 100000, startsAt: null,
    })
    // The stored figure is the one the preview showed.
    expect(preview.ok && preview.terms.discount?.amountMinor).toBe(memory.checkouts.get(started.checkoutId)?.couponAmountMinor)
    expect(couponGate.redemptions).toEqual([expect.objectContaining({ code: 'TWENTY', checkoutId: started.checkoutId, baseAmountMinor: 100000 })])

    // A double click reopens the same setup: one use, one Cashfree subscription.
    const again = await service.startCheckout({ subject, actor, interval: 'year', couponCode: 'TWENTY' })
    expect(again).toMatchObject({ checkoutId: started.checkoutId, chargeMode: 'merchant', couponAmountMinor: 80000 })
    expect(client.createSubscription).toHaveBeenCalledTimes(1)
    expect(couponGate.redemptions).toHaveLength(1)
  })

  it('keeps every other checkout on PERIODIC plans and Cashfree’s own charging, exactly as before', async () => {
    const { service, client, couponGate, memory } = setup()
    const plain = await startMonthly(service)
    expect(call(client.createPlan)).toEqual({ planId: `snsp_${hex(monthly.id)}`, name: 'Creator Pro monthly', amountMinor: 10000, interval: 'month', note: 'Sea N Shore Creator Pro' })
    expect(call(client.createSubscription)).not.toHaveProperty('authorizationOnly')
    expect(memory.checkouts.get(plain.checkoutId)).toMatchObject({ chargeMode: 'auto', couponAmountMinor: null, couponPayments: null })
    expect(plain).not.toHaveProperty('chargeMode')

    const other = { kind: 'profile' as const, profileId: '77777777-7777-4777-8777-777777777777' }
    couponGate.add({ code: 'WELCOME3', freeMonths: 3 })
    const partA = await service.startCheckout({ subject: other, actor: { id: other.profileId, email: 'ravi@example.com' }, interval: 'month', couponCode: 'WELCOME3' })
    expect(call(client.createSubscription, 1)).toMatchObject({ planId: `snsp_${hex(monthly.id)}`, firstChargeAt: new Date('2027-01-01T06:00:00.000Z') })
    expect(call(client.createSubscription, 1)).not.toHaveProperty('authorizationOnly')
    expect(memory.checkouts.get(partA.checkoutId)).toMatchObject({ chargeMode: 'auto', couponAmountMinor: null, couponFreeUntil: '2027-01-01T06:00:00.000Z' })
  })

  it('after approval gives the plan as an equivalent checkout would, then the job raises the first payment at the discounted price, once, with one notice', async () => {
    const context = setup()
    const { service, client, couponGate, memory, mailer } = context
    chargesDueFromMemory(context)
    distinctCharges(context)
    couponGate.add(twenty)
    const started = await service.startCheckout({ subject, actor, interval: 'month', couponCode: 'TWENTY' })
    // Cashfree's next_schedule_date (3 Oct) means nothing on an ON_DEMAND mandate: the first charge is due now.
    await service.handleWebhook(signed(statusWebhook(`snss_${hex(started.checkoutId)}`, 'ACTIVE')))
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'active', nextChargeAt: NOW.toISOString(), paidThroughAt: null })
    // Access until the first charge + grace, like any new mandate approved without a scheduled first charge (4 days).
    const [row] = memory.currentRows(subject)
    expect(row?.periodEndsAt).toBe(new Date(NOW.getTime() + 4 * 86_400_000).toISOString())

    const first = await service.runSweep()
    expect(first).toMatchObject({ chargesRaised: 1, chargeNotices: 1, failures: 0 })
    await service.runSweep()
    expect(client.raiseCharge).toHaveBeenCalledTimes(1)
    const raised = call(client.raiseCharge)
    expect(raised).toMatchObject({ subscriptionId: `snss_${hex(started.checkoutId)}`, paymentId: `sc${hex(started.checkoutId)}1`, amountMinor: 8000, remarks: 'Creator Pro payment 1 coupon' })
    expect(raised.scheduleAt.getTime()).toBeGreaterThanOrEqual(NOW.getTime() + 26 * 3600_000)
    expect(context.repository.listChargesDue).toHaveBeenCalledWith(NOW, 48, 50, { merchantOnly: true })

    // The advance notice, once, with the right numbers.
    expect(mailer).toHaveBeenCalledTimes(1)
    const notice = call(mailer)
    expect(notice.to).toBe('meera@example.com')
    expect(notice.subject).toBe('Creator Pro: ₹80 will be charged on 2 Oct 2026')
    expect(notice.text).toContain('This is discounted payment 1 of 3. 2 of 3 discounted payments left after this one.')
    expect(notice.idempotencyKey).toMatch(/^billing-charge-notice\/[0-9a-f-]+\/0$/)
    expect(context.noticesSent.size).toBe(1)

    // Cashfree reports the charge: the discounted amount pays the first month.
    await service.handleWebhook(signed({
      data: { subscription_id: `snss_${hex(started.checkoutId)}`, payment_id: raised.paymentId, cf_payment_id: `cf_${raised.paymentId}`, payment_type: 'CHARGE', payment_amount: 80, payment_currency: 'INR', payment_status: 'SUCCESS', payment_initiated_date: '2026-10-02T12:00:00+05:30' },
      event_time: '2026-10-02T12:01:00+05:30',
      type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
    }))
    // Owner (16 Dec): the month runs from when the money moved (event_time 12:01 IST), no longer from when the request
    // was created (12:00 IST here); the debit came before the time the charge was raised for, so it starts then.
    expect(raised.scheduleAt.getTime()).toBeGreaterThan(Date.parse('2026-10-02T06:31:00.000Z'))
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ paidThroughAt: '2026-11-02T06:31:00.000Z', nextChargeAt: '2026-11-02T06:31:00.000Z' })
    expect([...memory.payments.values()]).toEqual([expect.objectContaining({ amountMinor: 8000, status: 'success', paidAt: '2026-10-02T06:31:00.000Z', periodStart: '2026-10-02T06:31:00.000Z' })])

    // Owner (7 Dec): the "auto-pay is set up" email, once, with the date the job raised the first payment for.
    expect(context.setupMailer).toHaveBeenCalledTimes(1)
    const setupEmail = call(context.setupMailer)
    expect(setupEmail).toMatchObject({ to: 'meera@example.com', subject: 'Creator Pro: auto-pay is set up', category: 'billing_setup_email' })
    expect(setupEmail.idempotencyKey).toBe(`billing-setup-email/${started.checkoutId}/0`)
    expect(setupEmail.text).toContain([
      '1. Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.',
      '2. Your UPI app shows up to ₹100 per month (the full price). We only take ₹80 for the first 3 payments and email you before each one.',
      '3. Your first real payment of ₹80 is taken on 2 Oct 2026.',
    ].join('\n'))
  })

  it('charges payments 1..N at the discounted price and the full price from N+1, and says which one is the last', async () => {
    for (const [paidCycles, amount, text] of [
      [0, 8000, 'This is discounted payment 1 of 3. 2 of 3 discounted payments left after this one.'],
      [1, 8000, 'This is discounted payment 2 of 3. 1 of 3 discounted payments left after this one.'],
      [2, 8000, 'This is your last discounted payment; from 2 Nov 2026 ₹100 a month.'],
      [3, 10000, null],
      [7, 10000, null],
    ] as const) {
      const context = setup()
      chargesDueFromMemory(context)
      const checkout = seedMerchant(context, { paidCycles })
      await context.service.runSweep()
      expect(call(context.client.raiseCharge)).toMatchObject({ paymentId: `sc${hex(checkout.id)}${paidCycles + 1}`, amountMinor: amount })
      const notice = call(context.mailer)
      expect(notice.subject).toContain(amount === 8000 ? '₹80 ' : '₹100 ')
      if (text) expect(notice.text).toContain(text)
      else expect(notice.text).not.toContain('discounted')
    }
  })

  it('never raises a charge for an auto checkout in auto mode, even if one is listed, and global merchant mode is unchanged', async () => {
    const auto = setup()
    auto.memory.seedCheckout({ price: monthly, subject, status: 'active', nextChargeAt: '2026-10-02T06:00:00.000Z' })
    const summary = await auto.service.runSweep()
    expect(auto.client.raiseCharge).not.toHaveBeenCalled()
    expect(summary.chargesRaised).toBe(0)
    expect(auto.repository.listChargesDue).toHaveBeenCalledWith(NOW, 48, 50, { merchantOnly: true })
    expect(auto.mailer).not.toHaveBeenCalled()

    // CASHFREE_SUBSCRIPTION_CHARGE_MODE=merchant: every mandate, at its plan price, as before (and no coupon notice).
    const global = setup({ chargeMode: 'merchant' })
    const checkout = global.memory.seedCheckout({ price: monthly, subject, status: 'active', nextChargeAt: '2026-10-02T06:00:00.000Z' })
    await global.service.runSweep()
    expect(global.repository.listChargesDue).toHaveBeenCalledWith(NOW, 48, 50, { merchantOnly: false })
    expect(call(global.client.raiseCharge)).toMatchObject({ paymentId: `sc${hex(checkout.id)}2`, amountMinor: 10000, remarks: 'Creator Pro renewal' })
    expect(global.mailer).not.toHaveBeenCalled()
  })

  it('keeps an unsent notice for the next run when email is unavailable or fails, and never logs an address', async () => {
    const noMail = setup({ mailer: null })
    chargesDueFromMemory(noMail)
    seedMerchant(noMail)
    await expect(noMail.service.runSweep()).resolves.toMatchObject({ chargesRaised: 1, chargeNotices: 0 })
    expect(noMail.log).toHaveBeenCalledWith('billing_charge_notice_mailer_unavailable', { pending: 1 })
    expect(noMail.noticesSent.size).toBe(0)

    const failing = setup()
    chargesDueFromMemory(failing)
    seedMerchant(failing)
    failing.mailer.mockRejectedValueOnce(new Error('could not deliver to meera@example.com'))
    await expect(failing.service.runSweep()).resolves.toMatchObject({ chargesRaised: 1, chargeNotices: 0, failures: 1 })
    expect(failing.noticesSent.size).toBe(0)
    // Retried on the next run, then sent once.
    await expect(failing.service.runSweep()).resolves.toMatchObject({ chargesRaised: 0, chargeNotices: 1 })
    await failing.service.runSweep()
    expect(failing.mailer).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(failing.log.mock.calls)).not.toMatch(/@|Meera/)

    // A do-not-email address is skipped (the mailer says so) and the notice counts as done.
    const suppressed = setup()
    chargesDueFromMemory(suppressed)
    seedMerchant(suppressed)
    suppressed.mailer.mockResolvedValue(false)
    await expect(suppressed.service.runSweep()).resolves.toMatchObject({ chargeNotices: 1 })
    expect(suppressed.log).toHaveBeenCalledWith('billing_charge_notice_sent', expect.objectContaining({ recipients: 1, skipped: 1 }))
  })

  it('after a free trial, the discounted payments start when the trial ends, with no gap in access', async () => {
    const { service, client, couponGate, memory } = setup()
    memory.seedAccess({ subject, planCode: 'creator_pro', status: 'trialing', billingProvider: 'trial', providerSubscriptionId: 'trial_t1', periodStartedAt: NOW.toISOString(), periodEndsAt: '2027-01-01T06:00:00.000Z', cancelAtPeriodEnd: false })
    couponGate.add(twenty)
    const preview = await service.previewCoupon({ subject, interval: 'year', code: 'TWENTY' })
    expect(preview).toMatchObject({ ok: true, firstChargeAt: '2027-01-01T06:00:00.000Z' })
    const started = await service.startCheckout({ subject, actor, interval: 'year', couponCode: 'TWENTY' })
    expect(started).toMatchObject({ startsAt: '2027-01-01T06:00:00.000Z', chargeMode: 'merchant' })
    // Nothing is scheduled at Cashfree; the job raises the first payment when the trial ends.
    expect(call(client.createSubscription)).toMatchObject({ firstChargeAt: null, authorizationOnly: true })
    await service.handleWebhook(signed(statusWebhook(`snss_${hex(started.checkoutId)}`, 'ACTIVE')))
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ nextChargeAt: '2027-01-01T06:00:00.000Z', paidThroughAt: '2027-01-01T06:00:00.000Z' })
    const [row] = memory.currentRows(subject)
    expect(row).toMatchObject({ billingProvider: 'cashfree', periodEndsAt: '2027-01-04T06:00:00.000Z' })
  })

  it('cancel, Start again and a plan change behave as today; a plan change ends the coupon and its charges', async () => {
    const context = setup()
    chargesDueFromMemory(context)
    const { service, client, memory, couponGate } = context
    const checkout = seedMerchant(context, { nextChargeAt: '2026-10-20T00:00:00.000Z' })
    // Owner (31 Dec): the plan is paid to less than a day ahead, so the new mandate's first payment comes within a day or
    // two; Cashfree is asked first that nothing is still being taken on the current mandate (nothing is).
    ;(client.listSubscriptionPayments as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([])
    couponGate.add(twenty)
    // Switch to yearly: no coupon while a paid plan renews; the new mandate is a full-price PERIODIC one.
    await expect(service.startCheckout({ subject, actor, interval: 'year', couponCode: 'TWENTY' })).rejects.toMatchObject({ refusal: 'not_with_plan_change' })
    const yearlyPlan = await service.startCheckout({ subject, actor, interval: 'year' })
    expect(memory.checkouts.get(yearlyPlan.checkoutId)).toMatchObject({ chargeMode: 'auto', couponAmountMinor: null })
    expect(call(client.createSubscription)).toMatchObject({ planId: `snsp_${hex(yearly.id)}` })
    await service.refreshCheckout(yearlyPlan.checkoutId, { force: true })
    expect(memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced' })
    await service.runSweep()
    expect(client.raiseCharge).not.toHaveBeenCalled()

    // Cancel auto-renew on a discounted plan: cancelled at Cashfree, access to the paid-through date, no more charges.
    const other = setup()
    chargesDueFromMemory(other)
    const discounted = seedMerchant(other)
    await other.service.cancelAutoRenew({ subject, actorProfileId: profileId })
    expect(other.client.cancelSubscription).toHaveBeenCalledWith(discounted.providerSubscriptionId)
    await other.service.runSweep()
    expect(other.client.raiseCharge).not.toHaveBeenCalled()
  })

  describe('a charge Cashfree refused (Round 2 live test, 5-6 Dec)', () => {
    const refused = () => new CashfreeSubscriptionsError(400, 'paymentRemarks : allows only alphanumeric', 'api_request_failed', 'invalid_request_error')
    const chargeRow = (context: ReturnType<typeof setup>, checkout: CheckoutRecord, cycle = 1) =>
      [...context.memory.payments.values()].find((row) => row.providerPaymentId === `sc${hex(checkout.id)}${cycle}`)!

    it('raises it again on a later run with a date Cashfree accepts then, and the row, notice and date follow', async () => {
      let clock = NOW
      const context = setup({ clock: () => clock })
      chargesDueFromMemory(context)
      const checkout = seedMerchant(context)
      const raise = context.client.raiseCharge as unknown as ReturnType<typeof vi.fn>
      raise.mockRejectedValueOnce(refused())
      await expect(context.service.runSweep()).resolves.toMatchObject({ chargesRaised: 0, chargeNotices: 0, failures: 1 })
      expect(chargeRow(context, checkout)).toMatchObject({ status: 'pending', rawStatus: 'RAISE_ERROR', scheduledFor: '2026-10-02T08:00:00.000Z' })
      expect(context.mailer).not.toHaveBeenCalled()

      // An hour later the stored date is under a day ahead: the charge moves to now + 26 hours, recorded on the row.
      clock = new Date(NOW.getTime() + 3600_000)
      raise.mockResolvedValueOnce({ cfPaymentId: 'cf_second', status: 'PENDING' })
      await expect(context.service.runSweep()).resolves.toMatchObject({ chargesRaised: 1, chargeNotices: 1, failures: 0 })
      expect(raise).toHaveBeenCalledTimes(2)
      const second = call(raise, 1)
      expect(second.paymentId).toBe(`sc${hex(checkout.id)}1`)
      expect(second.scheduleAt.toISOString()).toBe('2026-10-02T09:00:00.000Z')
      expect(call(raise, 0).scheduleAt.toISOString()).toBe('2026-10-02T08:00:00.000Z')
      expect(chargeRow(context, checkout)).toMatchObject({ status: 'pending', rawStatus: 'PENDING', cfPaymentId: 'cf_second', scheduledFor: '2026-10-02T09:00:00.000Z' })
      expect(context.memory.audits.filter((entry) => entry.action === 'charge_rescheduled')).toEqual([
        expect.objectContaining({ details: expect.objectContaining({ from: '2026-10-02T08:00:00.000Z', scheduledFor: '2026-10-02T09:00:00.000Z' }) }),
      ])
      expect(call(context.mailer).subject).toBe('Creator Pro: ₹80 will be charged on 2 Oct 2026')

      // Raised now: never raised again.
      await context.service.runSweep()
      expect(raise).toHaveBeenCalledTimes(2)
    })

    it('keeps the stored date while Cashfree would still accept it (the same request again)', async () => {
      const context = setup()
      chargesDueFromMemory(context)
      const checkout = seedMerchant(context, { nextChargeAt: '2026-10-03T00:00:00.000Z' })
      const raise = context.client.raiseCharge as unknown as ReturnType<typeof vi.fn>
      raise.mockRejectedValueOnce(new PaymentProviderError('provider_unreachable'))
      await context.service.runSweep()
      await context.service.runSweep()
      expect(raise).toHaveBeenCalledTimes(2)
      expect(call(raise, 1)).toEqual(call(raise, 0))
      expect(chargeRow(context, checkout)).toMatchObject({ rawStatus: 'PENDING', scheduledFor: '2026-10-03T00:00:00.000Z' })
      expect(context.memory.audits.filter((entry) => entry.action === 'charge_rescheduled')).toHaveLength(0)
    })

    it('closes it as cancelled, not charged, once auto-renew is turned off, and never raises it again', async () => {
      const context = setup()
      chargesDueFromMemory(context)
      const checkout = seedMerchant(context)
      const raise = context.client.raiseCharge as unknown as ReturnType<typeof vi.fn>
      raise.mockRejectedValue(refused())
      await context.service.runSweep()
      expect(chargeRow(context, checkout)).toMatchObject({ status: 'pending', rawStatus: 'RAISE_ERROR' })

      await context.service.cancelAutoRenew({ subject, actorProfileId: profileId })
      expect(context.memory.checkouts.get(checkout.id)?.status).toBe('cancelled')
      await expect(context.service.runSweep()).resolves.toMatchObject({ chargesRaised: 0, chargesClosed: 1, failures: 0 })
      expect(chargeRow(context, checkout)).toMatchObject({ status: 'cancelled', rawStatus: 'NOT_RAISED', failureReason: 'plan_ended', cfPaymentId: null })
      expect(context.memory.audits.filter((entry) => entry.action === 'charge_closed')).toEqual([
        expect.objectContaining({ fromStatus: 'pending', toStatus: 'cancelled', details: expect.objectContaining({ reason: 'plan_ended', rawStatus: 'RAISE_ERROR' }) }),
      ])
      expect(context.log).toHaveBeenCalledWith('billing_charge_closed', expect.objectContaining({ checkoutId: checkout.id, reason: 'plan_ended' }))

      await expect(context.service.runSweep()).resolves.toMatchObject({ chargesClosed: 0, failures: 0 })
      expect(raise).toHaveBeenCalledTimes(1)
      expect(context.mailer).not.toHaveBeenCalled()
    })

    it('leaves alone a charge Cashfree took, and one still being raised, on a closed mandate', async () => {
      const context = setup()
      chargesDueFromMemory(context)
      const checkout = seedMerchant(context)
      await context.service.runSweep()
      const raised = chargeRow(context, checkout)
      expect(raised).toMatchObject({ status: 'pending', cfPaymentId: 'cfp_raised' })
      context.memory.checkouts.set(checkout.id, { ...context.memory.checkouts.get(checkout.id)!, status: 'cancelled' })
      const inFlight = { ...raised, id: 'in-flight', providerPaymentId: `sc${hex(checkout.id)}2`, cfPaymentId: null, rawStatus: 'RAISING', updatedAt: NOW.toISOString() }
      context.memory.payments.set(inFlight.id, inFlight)
      // Live Cashfree test (Dec): the job now also asks Cashfree to cancel the raised charge (cancelRaisedChargesOnClosedMandates).
      // Here Cashfree refuses, so it stays pending and keeps following Cashfree's own status, as before.
      ;(context.client.cancelSubscriptionPayment as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ outcome: 'refused', status: null, httpStatus: 400, cashfreeCode: 'payment_not_cancellable' })
      await expect(context.service.runSweep()).resolves.toMatchObject({ chargesClosed: 0 })
      expect(context.client.cancelSubscriptionPayment).toHaveBeenCalledTimes(1)
      expect(context.client.cancelSubscriptionPayment).toHaveBeenCalledWith(checkout.providerSubscriptionId, raised.providerPaymentId)
      expect(chargeRow(context, checkout)).toMatchObject({ status: 'pending', cfPaymentId: 'cfp_raised' })
      expect(context.memory.payments.get('in-flight')).toMatchObject({ status: 'pending', rawStatus: 'RAISING' })
    })
  })

  describe('turning auto-renew off cancels a charge already raised at Cashfree (live Cashfree test, Dec)', () => {
    const cancelPayment = (context: ReturnType<typeof setup>) => context.client.cancelSubscriptionPayment as unknown as ReturnType<typeof vi.fn>
    const rowFor = (context: ReturnType<typeof setup>, checkout: CheckoutRecord, cycle: number) =>
      [...context.memory.payments.values()].find((row) => row.providerPaymentId === `sc${hex(checkout.id)}${cycle}`)!
    const confirmed = { outcome: 'cancelled', status: 'CANCELLED', httpStatus: null, cashfreeCode: null }
    const refusedAnswer = { outcome: 'refused', status: null, httpStatus: 400, cashfreeCode: 'payment_not_cancellable' }

    /** A coupon plan with payment 1 taken and payment 2 raised at Cashfree about a day ahead (pending here). */
    async function raisedNext(context: ReturnType<typeof setup>) {
      chargesDueFromMemory(context)
      const checkout = seedMerchant(context, { paidCycles: 1 })
      await context.service.runSweep()
      expect(rowFor(context, checkout, 2)).toMatchObject({ status: 'pending', rawStatus: 'PENDING', cfPaymentId: 'cfp_raised', scheduledFor: '2026-10-02T08:00:00.000Z' })
      // While the mandate is open, nothing is cancelled.
      expect(cancelPayment(context)).not.toHaveBeenCalled()
      return checkout
    }

    it('cancels it at Cashfree after the mandate and marks it cancelled here, for a member or an admin, ending now or not', async () => {
      for (const input of [
        { actorType: 'member', endNow: false },
        { actorType: 'admin', endNow: false },
        { actorType: 'admin', endNow: true },
        { actorType: 'member', endNow: true },
      ] as const) {
        const context = setup()
        const checkout = await raisedNext(context)
        const order: string[] = []
        ;(context.client.cancelSubscription as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => { order.push('mandate'); return null })
        cancelPayment(context).mockImplementation(async (_id: string, paymentId: string) => { order.push(paymentId); return confirmed })
        await context.service.cancelAutoRenew({ subject, actorProfileId: profileId, ...input })
        expect(context.memory.checkouts.get(checkout.id)?.status).toBe('cancelled')
        // By our merchant payment id, only after the mandate's own cancel; payment 1 (taken) is never sent.
        expect(order).toEqual(['mandate', `sc${hex(checkout.id)}2`])
        expect(cancelPayment(context)).toHaveBeenCalledWith(checkout.providerSubscriptionId, `sc${hex(checkout.id)}2`)
        expect(rowFor(context, checkout, 2)).toMatchObject({ status: 'cancelled', rawStatus: 'CANCELLED', failureReason: 'auto_renew_off', cfPaymentId: 'cfp_raised' })
        expect(rowFor(context, checkout, 1)).toMatchObject({ status: 'success', rawStatus: 'SUCCESS' })
        expect(context.memory.audits.filter((entry) => entry.action === 'charge_cancelled')).toEqual([
          expect.objectContaining({ fromStatus: 'pending', toStatus: 'cancelled', details: expect.objectContaining({ checkoutId: checkout.id, reason: 'auto_renew_off', checkoutStatus: 'cancelled' }) }),
        ])
        expect(context.log).toHaveBeenCalledWith('billing_raised_charge_cancel', expect.objectContaining({ checkoutId: checkout.id, pending: 1, cancelled: 1, refused: 0, failed: 0 }))
        // Ids, statuses and counts only.
        expect(JSON.stringify(context.log.mock.calls)).not.toMatch(/meera|Meera|@example/)

        // The job neither raises it again nor asks Cashfree a second time.
        await expect(context.service.runSweep()).resolves.toMatchObject({ chargesRaised: 0, chargesClosed: 0, chargesCancelled: 0, failures: 0 })
        expect(cancelPayment(context)).toHaveBeenCalledTimes(1)
        expect(context.client.raiseCharge).toHaveBeenCalledTimes(1)
      }
    })

    it('payment history then shows it as cancelled, not scheduled', async () => {
      const context = setup()
      const checkout = await raisedNext(context)
      const payments = () => [...context.memory.payments.values()]
      const historyOf = () => buildPlanBillingView({
        plan: 'creator_pro', prices: [monthly], configured: true, now: NOW,
        billing: { access: null, accessIsCurrent: false, checkout: context.memory.checkouts.get(checkout.id)!, pendingCheckout: null, payments: payments(), trial: null },
      }).history
      const raisedId = rowFor(context, checkout, 2).id
      expect(historyOf().find((row) => row.id === raisedId)).toMatchObject({ status: 'Scheduled', tone: 'pending' })
      await context.service.cancelAutoRenew({ subject, actorProfileId: profileId })
      expect(historyOf().find((row) => row.id === raisedId)).toMatchObject({ status: 'Cancelled — not charged', tone: 'neutral' })

      // Settings › Payment history reads the same row.
      const raised = rowFor(context, checkout, 2)
      let call = 0
      const entries = await createPaymentHistoryRepository({
        query: async () => (call++ === 0
          ? [{ id: raised.id, amount_minor: String(raised.amountMinor), currency: 'INR', status: raised.status, paid_at: raised.paidAt, scheduled_for: raised.scheduledFor, created_at: raised.createdAt, plan_code: 'creator_pro', billing_interval: 'month' }]
          : []),
      }).listForProfile(profileId)
      expect(paymentHistoryRows(entries)).toEqual([expect.objectContaining({ status: 'Cancelled — not charged', tone: 'neutral', amount: '₹80' })])
    })

    it('leaves it pending when Cashfree refuses or cannot be reached, and never fails turning auto-renew off', async () => {
      for (const answer of [refusedAnswer, { outcome: 'failed', status: null, httpStatus: 500, cashfreeCode: null }, 'throws'] as const) {
        const context = setup()
        const checkout = await raisedNext(context)
        if (answer === 'throws') cancelPayment(context).mockRejectedValue(new Error('unexpected'))
        else cancelPayment(context).mockResolvedValue(answer)
        await expect(context.service.cancelAutoRenew({ subject, actorProfileId: profileId })).resolves.toMatchObject({ access: { cancelAtPeriodEnd: true } })
        expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'cancelled' })
        expect(rowFor(context, checkout, 2)).toMatchObject({ status: 'pending', rawStatus: 'PENDING', failureReason: null })
        expect(context.memory.audits.some((entry) => entry.action === 'charge_cancelled')).toBe(false)
        if (answer === 'throws') {
          expect(context.log).toHaveBeenCalledWith('billing_raised_charge_cancel_failed', { checkoutId: checkout.id, message: 'Error' })
        } else {
          expect(context.log).toHaveBeenCalledWith('billing_raised_charge_cancel', expect.objectContaining({
            checkoutId: checkout.id, pending: 1, cancelled: 0, [answer.outcome]: 1,
            payments: [expect.objectContaining({ paymentId: `sc${hex(checkout.id)}2`, cfPaymentId: 'cfp_raised', outcome: answer.outcome, marked: false })],
          }))
        }
      }
    })

    it('the billing job asks Cashfree again on each run while the charge is ahead, once per run, until it confirms', async () => {
      let clock = NOW
      const context = setup({ clock: () => clock })
      const checkout = await raisedNext(context)
      cancelPayment(context).mockResolvedValue(refusedAnswer)
      await context.service.cancelAutoRenew({ subject, actorProfileId: profileId })
      expect(cancelPayment(context)).toHaveBeenCalledTimes(1)

      // Listed twice in one run (as a query could): still asked once.
      const listing = context.repository.listRaisedChargesOnClosedMandates
      const real = listing.getMockImplementation()!
      listing.mockImplementationOnce(async (...args: Parameters<typeof real>) => { const rows = await real(...args); return [...rows, ...rows] })
      clock = new Date(NOW.getTime() + 3600_000)
      await expect(context.service.runSweep()).resolves.toMatchObject({ chargesCancelled: 0, failures: 0 })
      expect(cancelPayment(context)).toHaveBeenCalledTimes(2)
      expect(rowFor(context, checkout, 2)).toMatchObject({ status: 'pending' })
      expect(context.log).toHaveBeenCalledWith('billing_raised_charge_cancel_retry', expect.objectContaining({ checkoutId: checkout.id, checkoutStatus: 'cancelled', outcome: 'refused', marked: false }))

      cancelPayment(context).mockResolvedValue(confirmed)
      clock = new Date(NOW.getTime() + 2 * 3600_000)
      await expect(context.service.runSweep()).resolves.toMatchObject({ chargesCancelled: 1, failures: 0 })
      expect(cancelPayment(context)).toHaveBeenLastCalledWith(checkout.providerSubscriptionId, `sc${hex(checkout.id)}2`)
      expect(rowFor(context, checkout, 2)).toMatchObject({ status: 'cancelled', failureReason: 'auto_renew_off' })
      expect(context.memory.audits.filter((entry) => entry.action === 'charge_cancelled')).toHaveLength(1)

      await expect(context.service.runSweep()).resolves.toMatchObject({ chargesCancelled: 0 })
      expect(cancelPayment(context)).toHaveBeenCalledTimes(3)
      expect(context.client.raiseCharge).toHaveBeenCalledTimes(1)
    })

    it('the job skips a charge whose date has passed or of another environment, and gives a replaced mandate’s charge plan_ended', async () => {
      // The debit date has passed: Cashfree's own answer (webhook, payments list) decides.
      let clock = NOW
      const late = setup({ clock: () => clock })
      const lateCheckout = await raisedNext(late)
      late.memory.checkouts.set(lateCheckout.id, { ...late.memory.checkouts.get(lateCheckout.id)!, status: 'cancelled' })
      clock = new Date('2026-10-02T09:00:00.000Z')
      await late.service.runSweep()
      expect(cancelPayment(late)).not.toHaveBeenCalled()
      expect(rowFor(late, lateCheckout, 2)).toMatchObject({ status: 'pending' })

      // Another Cashfree environment: not ours to cancel with this client.
      const other = setup()
      const otherCheckout = await raisedNext(other)
      other.memory.checkouts.set(otherCheckout.id, { ...other.memory.checkouts.get(otherCheckout.id)!, status: 'cancelled', environment: 'production' })
      await other.service.runSweep()
      expect(cancelPayment(other)).not.toHaveBeenCalled()

      // A mandate replaced by a plan change.
      const replaced = setup()
      const replacedCheckout = await raisedNext(replaced)
      replaced.memory.checkouts.set(replacedCheckout.id, { ...replaced.memory.checkouts.get(replacedCheckout.id)!, status: 'replaced' })
      await expect(replaced.service.runSweep()).resolves.toMatchObject({ chargesCancelled: 1 })
      expect(cancelPayment(replaced)).toHaveBeenCalledWith(replacedCheckout.providerSubscriptionId, `sc${hex(replacedCheckout.id)}2`)
      expect(rowFor(replaced, replacedCheckout, 2)).toMatchObject({ status: 'cancelled', failureReason: 'plan_ended' })
    })

    it('leaves a charge that never reached Cashfree to closeStrandedCharges, and never touches a payment Cashfree took', async () => {
      const context = setup()
      const checkout = await raisedNext(context)
      const unraised = { ...rowFor(context, checkout, 2), id: 'unraised-3', providerPaymentId: `sc${hex(checkout.id)}3`, cfPaymentId: null, rawStatus: 'RAISE_ERROR' }
      context.memory.payments.set(unraised.id, unraised)
      const taken = { ...context.memory.payments.get('paid-1')! }
      await context.service.cancelAutoRenew({ subject, actorProfileId: profileId })
      expect(cancelPayment(context)).toHaveBeenCalledTimes(1)
      expect(cancelPayment(context)).toHaveBeenCalledWith(checkout.providerSubscriptionId, `sc${hex(checkout.id)}2`)
      expect(context.memory.payments.get('unraised-3')).toMatchObject({ status: 'pending', rawStatus: 'RAISE_ERROR' })
      expect(context.memory.payments.get('paid-1')).toEqual(taken)

      await expect(context.service.runSweep()).resolves.toMatchObject({ chargesClosed: 1, chargesCancelled: 0, failures: 0 })
      expect(context.memory.payments.get('unraised-3')).toMatchObject({ status: 'cancelled', rawStatus: 'NOT_RAISED', failureReason: 'plan_ended' })
      expect(context.memory.payments.get('paid-1')).toEqual(taken)
      expect(cancelPayment(context)).toHaveBeenCalledTimes(1)
    })

    it('does not mark a charge Cashfree took meanwhile, even when it confirms the cancel', async () => {
      const context = setup()
      const checkout = await raisedNext(context)
      const raised = rowFor(context, checkout, 2)
      cancelPayment(context).mockImplementation(async () => {
        context.memory.payments.set(raised.id, { ...context.memory.payments.get(raised.id)!, status: 'success', rawStatus: 'SUCCESS', paidAt: NOW.toISOString() })
        return confirmed
      })
      await context.service.cancelAutoRenew({ subject, actorProfileId: profileId })
      expect(context.memory.payments.get(raised.id)).toMatchObject({ status: 'success', rawStatus: 'SUCCESS', failureReason: null })
      expect(context.memory.audits.some((entry) => entry.action === 'charge_cancelled')).toBe(false)
      expect(context.log).toHaveBeenCalledWith('billing_raised_charge_cancel', expect.objectContaining({ cancelled: 1, payments: [expect.objectContaining({ outcome: 'cancelled', marked: false })] }))
      await context.service.runSweep()
      expect(cancelPayment(context)).toHaveBeenCalledTimes(1)
    })

    it('global merchant charge mode: an auto checkout whose renewals the job raised gets the same cancel, at cancel time and in the job', async () => {
      // CASHFREE_SUBSCRIPTION_CHARGE_MODE=merchant: the job raises every mandate's renewals, 'auto' checkouts included.
      const seedRaisedAuto = async (context: ReturnType<typeof setup>) => {
        const checkout = context.memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-02T06:00:00.000Z', nextChargeAt: '2026-10-02T06:00:00.000Z' })
        context.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-05T06:00:00.000Z', cancelAtPeriodEnd: false })
        await context.service.runSweep()
        expect(checkout.chargeMode ?? 'auto').toBe('auto')
        expect(rowFor(context, checkout, 2)).toMatchObject({ status: 'pending', rawStatus: 'PENDING', cfPaymentId: 'cfp_raised' })
        expect(cancelPayment(context)).not.toHaveBeenCalled()
        return checkout
      }

      // At cancel time.
      const atCancel = setup({ chargeMode: 'merchant' })
      const cancelledCheckout = await seedRaisedAuto(atCancel)
      await atCancel.service.cancelAutoRenew({ subject, actorProfileId: profileId })
      expect(atCancel.client.cancelSubscription).toHaveBeenCalledWith(cancelledCheckout.providerSubscriptionId)
      expect(atCancel.repository.listRaisedPendingCharges).toHaveBeenCalledWith(cancelledCheckout.id, { merchantOnly: false })
      expect(cancelPayment(atCancel)).toHaveBeenCalledWith(cancelledCheckout.providerSubscriptionId, `sc${hex(cancelledCheckout.id)}2`)
      expect(rowFor(atCancel, cancelledCheckout, 2)).toMatchObject({ status: 'cancelled', failureReason: 'auto_renew_off' })

      // In the job, after a refused cancel.
      const inJob = setup({ chargeMode: 'merchant' })
      const retried = await seedRaisedAuto(inJob)
      cancelPayment(inJob).mockResolvedValueOnce(refusedAnswer)
      await inJob.service.cancelAutoRenew({ subject, actorProfileId: profileId })
      expect(rowFor(inJob, retried, 2)).toMatchObject({ status: 'pending' })
      await expect(inJob.service.runSweep()).resolves.toMatchObject({ chargesCancelled: 1, failures: 0 })
      expect(inJob.repository.listRaisedChargesOnClosedMandates).toHaveBeenLastCalledWith(NOW, 50, { merchantOnly: false })
      expect(cancelPayment(inJob)).toHaveBeenCalledTimes(2)
      expect(rowFor(inJob, retried, 2)).toMatchObject({ status: 'cancelled', failureReason: 'auto_renew_off' })
    })

    it('leaves the auto path unchanged: in auto charge mode a mandate Cashfree charges itself has no payment cancelled', async () => {
      const context = setup()
      chargesDueFromMemory(context)
      const checkout = context.memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-02T06:00:00.000Z', nextChargeAt: '2026-10-02T06:00:00.000Z' })
      context.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-05T06:00:00.000Z', cancelAtPeriodEnd: false })
      // A pending charge Cashfree scheduled itself, as its webhook records it.
      context.memory.payments.set('cashfree-own', {
        id: 'cashfree-own', checkoutId: checkout.id, subject, providerPaymentId: 'cf-scheduled-1', cfPaymentId: '9001', paymentType: 'CHARGE', amountMinor: 10000,
        currency: 'INR', status: 'pending', rawStatus: 'PENDING', failureReason: null, periodStart: null, periodEnd: null, scheduledFor: '2026-10-02T08:00:00.000Z',
        paidAt: null, createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
      })
      await context.service.runSweep()
      expect(context.client.raiseCharge).not.toHaveBeenCalled()
      await context.service.cancelAutoRenew({ subject, actorProfileId: profileId })
      expect(context.client.cancelSubscription).toHaveBeenCalledWith(checkout.providerSubscriptionId)
      expect(context.repository.listRaisedPendingCharges).not.toHaveBeenCalled()
      await context.service.runSweep()
      expect(context.repository.listRaisedChargesOnClosedMandates).toHaveBeenLastCalledWith(NOW, 50, { merchantOnly: true })
      expect(cancelPayment(context)).not.toHaveBeenCalled()
      expect(context.memory.payments.get('cashfree-own')).toMatchObject({ status: 'pending' })
    })
  })

  it('does not use a discount that is no discount at the plan price (the ₹1 floor)', async () => {
    const { service, couponGate, prices, client } = setup()
    prices[0]!.amountMinor = 100
    couponGate.add({ code: 'NINETYNINE', discountKind: 'percent', percentOff: 99, freeMonths: null, periods: 2 })
    await expect(service.previewCoupon({ subject, interval: 'month', code: 'NINETYNINE' })).resolves.toEqual({ ok: false, refusal: 'not_available_yet' })
    await expect(service.startCheckout({ subject, actor, interval: 'month', couponCode: 'NINETYNINE' })).rejects.toMatchObject({ refusal: 'not_available_yet' })
    expect(client.createSubscription).not.toHaveBeenCalled()
  })

  describe('admin-only daily test prices for the supervised live test (owner 2 Dec)', () => {
    it('never offers or accepts an admin-only test price to anyone but an administrator, checked on the server', async () => {
      const { service, client, repository, memory, couponGate } = setup()
      couponGate.add({ code: 'HALF2', discountKind: 'percent', percentOff: 50, freeMonths: null, periods: 2, intervals: ['day'] })
      await expect(service.startCheckout({ subject, actor, interval: 'day' })).rejects.toBeInstanceOf(PlanPriceUnavailableError)
      await expect(service.startCheckout({ subject, actor, interval: 'day', couponCode: 'HALF2', allowAdminOnlyPrices: false })).rejects.toBeInstanceOf(PlanPriceUnavailableError)
      await expect(service.previewCoupon({ subject, interval: 'day', code: 'HALF2' })).rejects.toBeInstanceOf(PlanPriceUnavailableError)
      // Even if a lookup handed one back, a member is refused.
      repository.getActivePrice.mockResolvedValueOnce({ ...dailyTest })
      await expect(service.startCheckout({ subject, actor, interval: 'day' })).rejects.toBeInstanceOf(PlanPriceUnavailableError)
      // A daily price that is not admin-only is refused for everyone.
      repository.getActivePrice.mockResolvedValueOnce({ ...dailyTest, adminOnly: false })
      await expect(service.startCheckout({ subject, actor, interval: 'day', allowAdminOnlyPrices: true })).rejects.toBeInstanceOf(PlanPriceUnavailableError)
      expect(client.createSubscription).not.toHaveBeenCalled()

      // An administrator gets it: a PERIODIC daily plan without a coupon, marked as a test checkout.
      const started = await service.startCheckout({ subject, actor, interval: 'day', allowAdminOnlyPrices: true })
      expect(call(client.createPlan)).toMatchObject({ planId: `snsp_${hex(dailyTest.id)}`, interval: 'day', amountMinor: 1000 })
      expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ interval: 'day', amountMinor: 1000, adminTest: true, chargeMode: 'auto' })
      await expect(service.previewCoupon({ subject: { kind: 'profile', profileId: '77777777-7777-4777-8777-777777777777' }, interval: 'day', code: 'HALF2', allowAdminOnlyPrices: true }))
        .resolves.toMatchObject({ ok: true, terms: { amountMinor: 1000, discount: { percentOff: 50, amountMinor: 500, payments: 2 } } })
    })

    it('a ₹10 test price with 50% off for 2 payments charges ₹5, ₹5, then ₹10, a day apart, with a notice before each', async () => {
      let clock = NOW
      const context = setup({ clock: () => clock })
      const { service, client, couponGate, memory, mailer } = context
      chargesDueFromMemory(context)
      distinctCharges(context)
      couponGate.add({ code: 'HALF2', discountKind: 'percent', percentOff: 50, freeMonths: null, periods: 2, intervals: ['day'] })
      const started = await service.startCheckout({ subject, actor, interval: 'day', couponCode: 'HALF2', allowAdminOnlyPrices: true })
      expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ interval: 'day', chargeMode: 'merchant', couponAmountMinor: 500, couponPayments: 2, adminTest: true })
      expect(call(client.createPlan)).toMatchObject({ planId: `snsd_${hex(dailyTest.id)}`, planType: 'ON_DEMAND', amountMinor: 1000 })
      await service.handleWebhook(signed(statusWebhook(`snss_${hex(started.checkoutId)}`, 'ACTIVE')))

      const raised: Array<{ paymentId: string; amountMinor: number; scheduleAt: Date }> = []
      for (let payment = 1; payment <= 3; payment += 1) {
        await service.runSweep()
        expect(client.raiseCharge).toHaveBeenCalledTimes(payment)
        const charge = call(client.raiseCharge, payment - 1) as { paymentId: string; amountMinor: number; scheduleAt: Date }
        raised.push(charge)
        // The advance notice went out in the same run, before the payment date.
        expect(mailer).toHaveBeenCalledTimes(payment)
        expect(charge.scheduleAt.getTime()).toBeGreaterThan(clock.getTime())
        // Cashfree takes it on its date.
        clock = charge.scheduleAt
        await service.handleWebhook(signed({
          data: {
            subscription_id: `snss_${hex(started.checkoutId)}`, payment_id: charge.paymentId, cf_payment_id: `cf_${charge.paymentId}`, payment_type: 'CHARGE',
            payment_amount: charge.amountMinor / 100, payment_currency: 'INR', payment_status: 'SUCCESS', payment_initiated_date: charge.scheduleAt.toISOString(),
          },
          event_time: charge.scheduleAt.toISOString(),
          type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
        }))
        clock = new Date(clock.getTime() + 60_000)
      }

      expect(raised.map((charge) => charge.amountMinor)).toEqual([500, 500, 1000])
      expect(raised.map((charge) => charge.paymentId)).toEqual([1, 2, 3].map((cycle) => `sc${hex(started.checkoutId)}${cycle}`))
      // The next charge is due one day after the last; the ~1-day UPI pre-debit floor (26 h) keeps it at least that far.
      for (const [index, charge] of raised.slice(1).entries()) {
        const gap = charge.scheduleAt.getTime() - raised[index]!.scheduleAt.getTime()
        expect(gap).toBeGreaterThanOrEqual(24 * 3600_000)
        expect(gap).toBeLessThanOrEqual(27 * 3600_000)
      }
      const notices = mailer.mock.calls.map(([input]) => input.text)
      expect(notices[0]).toContain('This is discounted payment 1 of 2. 1 of 2 discounted payments left after this one.')
      expect(notices[1]).toMatch(/This is your last discounted payment; from \d{1,2} [A-Z][a-z]{2} \d{4} ₹10 a day\./)
      expect(notices[2]).not.toContain('discounted')
      expect(mailer.mock.calls.map(([input]) => input.subject)).toEqual([
        expect.stringMatching(/^Creator Pro: ₹5 will be charged on /), expect.stringMatching(/^Creator Pro: ₹5 will be charged on /), expect.stringMatching(/^Creator Pro: ₹10 will be charged on /),
      ])
      // Every payment was accepted at its own amount and paid one more day.
      const paid = [...memory.payments.values()].filter((row) => row.status === 'success').map((row) => row.amountMinor)
      expect(paid).toEqual([500, 500, 1000])
      expect(memory.audits.some((entry) => entry.action === 'charge_amount_mismatch')).toBe(false)
    })
  })

  describe('the "Partial-discount coupons for members" switch (owner 2 Dec)', () => {
    it('while off, refuses a 1–99% coupon for members at preview and checkout, and accepts it on an admin-only test price', async () => {
      const { service, client, couponGate } = setup({ partialDiscountsForMembers: false })
      couponGate.add(twenty)
      couponGate.add({ code: 'HALF2', discountKind: 'percent', percentOff: 50, freeMonths: null, periods: 2, intervals: ['day'] })
      await expect(service.previewCoupon({ subject, interval: 'month', code: 'TWENTY' })).resolves.toEqual({ ok: false, refusal: 'not_available_yet' })
      await expect(service.startCheckout({ subject, actor, interval: 'month', couponCode: 'TWENTY' })).rejects.toMatchObject({ refusal: 'not_available_yet' })
      expect(client.createSubscription).not.toHaveBeenCalled()
      // Free-time coupons are not affected.
      couponGate.add({ code: 'WELCOME3', freeMonths: 3 })
      await expect(service.previewCoupon({ subject, interval: 'month', code: 'WELCOME3' })).resolves.toMatchObject({ ok: true })
      // The supervised live test: an administrator on the admin-only test price.
      await expect(service.previewCoupon({ subject, interval: 'day', code: 'HALF2', allowAdminOnlyPrices: true })).resolves.toMatchObject({ ok: true, terms: { discount: { amountMinor: 500 } } })
      const started = await service.startCheckout({ subject, actor, interval: 'day', couponCode: 'HALF2', allowAdminOnlyPrices: true })
      expect(started).toMatchObject({ chargeMode: 'merchant', couponAmountMinor: 500 })
    })

    it('once on, members can use it; an unreadable setting counts as off', async () => {
      const on = setup({ partialDiscountsForMembers: true })
      on.couponGate.add(twenty)
      await expect(on.service.startCheckout({ subject, actor, interval: 'month', couponCode: 'TWENTY' })).resolves.toMatchObject({ chargeMode: 'merchant', couponAmountMinor: 8000 })

      const memory = createMemoryBillingStore(() => NOW)
      const gate = createMemoryCouponGate(memory.checkouts, () => NOW)
      gate.add(twenty)
      const failing = createSubscriptionService({
        coupons: gate.gate,
        partialDiscountsForMembers: async () => { throw new Error('db down') },
        repository: { getActivePrice: async () => ({ ...monthly }), getSubjectBilling: async () => ({ access: null, accessIsCurrent: false, checkout: null, pendingCheckout: null, payments: [] }) } as unknown as SubscriptionRepository,
        transaction: async (fn) => fn({} as DatabaseQueryClient),
        storeFor: () => memory.store,
        now: () => NOW,
      })
      await expect(failing.previewCoupon({ subject, interval: 'month', code: 'TWENTY' })).resolves.toEqual({ ok: false, refusal: 'not_available_yet' })
    })
  })

  describe('one automatic retry of a failed charge (owner 2 Dec)', () => {
    /**
     * A first attempt recorded as failed here, and what Cashfree's payments list says about it (owner 2 Dec: it is
     * re-read before a retry). `cashfree`: its status there, 'absent' (not in the list), 'not_offered' (no list) or
     * 'unreachable'.
     */
    function seedFailed(context: ReturnType<typeof setup>, checkout: CheckoutRecord, cycle: number, amountMinor = 8000, cashfree: string = 'FAILED') {
      context.memory.payments.set(`failed-${cycle}`, {
        id: `failed-${cycle}`, checkoutId: checkout.id, subject, providerPaymentId: `sc${hex(checkout.id)}${cycle}`, cfPaymentId: `cffailed${cycle}`, paymentType: 'CHARGE',
        amountMinor, currency: 'INR', status: 'failed', rawStatus: 'FAILED', failureReason: 'Insufficient funds', periodStart: null, periodEnd: null,
        scheduledFor: NOW.toISOString(), paidAt: null, createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
      })
      const list = context.client.listSubscriptionPayments as unknown as ReturnType<typeof vi.fn>
      if (cashfree === 'unreachable') list.mockRejectedValue(new PaymentProviderError('provider_unreachable'))
      else if (cashfree === 'not_offered') list.mockResolvedValue(null)
      else {
        list.mockResolvedValue(cashfree === 'absent' ? [] : [{
          paymentId: `sc${hex(checkout.id)}${cycle}`, cfPaymentId: `cffailed${cycle}`, paymentType: 'CHARGE', status: cashfree, amountMinor,
          currency: 'INR', scheduledFor: NOW.toISOString(), initiatedAt: NOW.toISOString(), failureReason: cashfree === 'FAILED' ? 'Insufficient funds' : null,
        }])
      }
    }

    it('raises the failed payment once more about a day later, at the same amount, with a "second attempt" notice, and never twice', async () => {
      const context = setup()
      chargesDueFromMemory(context)
      distinctCharges(context)
      const checkout = seedMerchant(context, { paidCycles: 1 })
      seedFailed(context, checkout, 2)
      const first = await context.service.runSweep()
      expect(first).toMatchObject({ chargesRaised: 1, chargeNotices: 1 })
      const retry = call(context.client.raiseCharge)
      expect(retry).toMatchObject({ paymentId: `sc${hex(checkout.id)}2r`, amountMinor: 8000, remarks: 'Creator Pro payment 2 coupon retry' })
      expect(retry.scheduleAt.getTime()).toBeGreaterThanOrEqual(NOW.getTime() + 26 * 3600_000)
      expect(retry.scheduleAt.getTime()).toBeLessThan(Date.parse('2026-10-05T06:00:00.000Z'))
      const notice = call(context.mailer)
      expect(notice.subject).toMatch(/^Creator Pro: second attempt, ₹80 will be charged on /)
      expect(notice.text).toContain('didn’t go through, so we’ll try once more')
      expect(notice.text).toContain('This is discounted payment 2 of 3.')
      expect(context.memory.audits.filter((entry) => entry.action === 'charge_retry_requested')).toHaveLength(1)

      // Running again changes nothing; a failed retry is not retried again.
      await context.service.runSweep()
      const retryRow = [...context.memory.payments.values()].find((row) => row.providerPaymentId === retry.paymentId)!
      context.memory.payments.set(retryRow.id, { ...retryRow, status: 'failed', rawStatus: 'FAILED' })
      await context.service.runSweep()
      expect(context.client.raiseCharge).toHaveBeenCalledTimes(1)
      expect(context.mailer).toHaveBeenCalledTimes(1)
    })

    it('raises the retry only when Cashfree confirms the first attempt failed, or does not list it at all', async () => {
      for (const cashfree of ['FAILED', 'CANCELLED', 'absent']) {
        const context = setup()
        chargesDueFromMemory(context)
        const checkout = seedMerchant(context, { paidCycles: 1 })
        seedFailed(context, checkout, 2, 8000, cashfree)
        await context.service.runSweep()
        expect(call(context.client.raiseCharge)).toMatchObject({ paymentId: `sc${hex(checkout.id)}2r`, amountMinor: 8000 })
      }
    })

    it('records a first attempt Cashfree still has pending or has taken, and never retries it', async () => {
      for (const cashfree of ['PENDING', 'SUCCESS']) {
        const context = setup()
        chargesDueFromMemory(context)
        const checkout = seedMerchant(context, { paidCycles: 1 })
        seedFailed(context, checkout, 2, 8000, cashfree)
        await context.service.runSweep()
        await context.service.runSweep()
        // No retry of payment 2 (once payment 2 is paid, the job moves on to payment 3 as usual).
        const raised = (context.client.raiseCharge as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([input]) => input.paymentId)
        expect(raised).not.toContain(`sc${hex(checkout.id)}2r`)
        expect(raised).toEqual(cashfree === 'SUCCESS' ? [`sc${hex(checkout.id)}3`] : [])
        expect(context.memory.payments.get('failed-2')).toMatchObject({ status: cashfree === 'SUCCESS' ? 'success' : 'pending' })
        if (cashfree === 'SUCCESS') expect(Date.parse(context.memory.checkouts.get(checkout.id)!.paidThroughAt!)).toBeGreaterThan(Date.parse('2026-10-02T06:00:00.000Z'))
        expect(context.memory.audits.some((entry) => entry.action === 'charge_retry_requested')).toBe(false)
      }
    })

    it('skips the retry for this run when Cashfree cannot be asked, and raises it on a later run once Cashfree confirms', async () => {
      const context = setup()
      chargesDueFromMemory(context)
      distinctCharges(context)
      const checkout = seedMerchant(context, { paidCycles: 1 })
      seedFailed(context, checkout, 2, 8000, 'unreachable')
      await context.service.runSweep()
      expect(context.client.raiseCharge).not.toHaveBeenCalled()
      expect(context.log).toHaveBeenCalledWith('billing_charge_retry_unconfirmed', expect.objectContaining({ checkoutId: checkout.id, cycle: 2, reason: 'cashfree_unreachable' }))
      // A payments list Cashfree does not offer cannot confirm anything either.
      seedFailed(context, checkout, 2, 8000, 'not_offered')
      await context.service.runSweep()
      expect(context.client.raiseCharge).not.toHaveBeenCalled()
      seedFailed(context, checkout, 2, 8000, 'FAILED')
      await context.service.runSweep()
      expect(call(context.client.raiseCharge)).toMatchObject({ paymentId: `sc${hex(checkout.id)}2r` })
      expect(JSON.stringify(context.log.mock.calls)).not.toMatch(/@|Meera/)
    })

    it('does not retry once the grace period would be over, nor on a mandate Cashfree charges itself', async () => {
      const late = setup()
      chargesDueFromMemory(late)
      const checkout = seedMerchant(late, { paidCycles: 1 })
      const [row] = late.memory.currentRows(subject)
      late.memory.access.set(row!.id, { ...row!, status: 'past_due', periodEndsAt: '2026-10-02T06:00:00.000Z' })
      seedFailed(late, checkout, 2)
      await late.service.runSweep()
      expect(late.client.raiseCharge).not.toHaveBeenCalled()

      // Global merchant mode on an ordinary mandate: each cycle is raised once, as before (no retry).
      const global = setup({ chargeMode: 'merchant' })
      const plain = global.memory.seedCheckout({ price: monthly, subject, status: 'active', nextChargeAt: '2026-10-02T06:00:00.000Z' })
      global.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'past_due', billingProvider: 'cashfree', providerSubscriptionId: plain.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-09T06:00:00.000Z', cancelAtPeriodEnd: false })
      seedFailed(global, plain, 2, 10000)
      await global.service.runSweep()
      expect(global.client.raiseCharge).not.toHaveBeenCalled()
    })

    it('raises a refused retry again only while the grace period covers its new date, else closes it, not charged (5-6 Dec)', async () => {
      let clock = NOW
      const context = setup({ clock: () => clock })
      chargesDueFromMemory(context)
      const checkout = seedMerchant(context, { paidCycles: 1 })
      seedFailed(context, checkout, 2)
      const raise = context.client.raiseCharge as unknown as ReturnType<typeof vi.fn>
      raise.mockRejectedValueOnce(new CashfreeSubscriptionsError(400, 'refused', 'api_request_failed', 'invalid_request_error'))
      await context.service.runSweep()
      const retryRow = () => [...context.memory.payments.values()].find((row) => row.providerPaymentId === `sc${hex(checkout.id)}2r`)!
      expect(retryRow()).toMatchObject({ status: 'pending', rawStatus: 'RAISE_ERROR' })

      // Three days on, a new date (now + 26 h = 5 Oct 08:00) would land after the plan's grace ends (5 Oct 06:00):
      // closed, never raised.
      clock = new Date('2026-10-04T06:00:00.000Z')
      await context.service.runSweep()
      expect(raise).toHaveBeenCalledTimes(1)
      expect(retryRow()).toMatchObject({ status: 'cancelled', rawStatus: 'NOT_RAISED', failureReason: 'grace_ended' })
      expect(context.memory.audits.filter((entry) => entry.action === 'charge_closed')).toHaveLength(1)
      await context.service.runSweep()
      expect(raise).toHaveBeenCalledTimes(1)
    })

    it('a success on the retry pays the period normally, counted as that payment number', async () => {
      const context = setup()
      chargesDueFromMemory(context)
      distinctCharges(context)
      const checkout = seedMerchant(context, { paidCycles: 1 })
      seedFailed(context, checkout, 2)
      await context.service.runSweep()
      const retry = call(context.client.raiseCharge)
      await context.service.handleWebhook(signed({
        data: {
          subscription_id: checkout.providerSubscriptionId, payment_id: retry.paymentId, cf_payment_id: `cf_${retry.paymentId}`, payment_type: 'CHARGE',
          payment_amount: 80, payment_currency: 'INR', payment_status: 'SUCCESS', payment_initiated_date: retry.scheduleAt.toISOString(),
        },
        event_time: retry.scheduleAt.toISOString(),
        type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
      }))
      expect(context.memory.audits.some((entry) => entry.action === 'charge_amount_mismatch')).toBe(false)
      const paid = context.memory.checkouts.get(checkout.id)!
      expect(Date.parse(paid.paidThroughAt!)).toBeGreaterThan(Date.parse('2026-11-01T00:00:00.000Z'))
      const [row] = context.memory.currentRows(subject)
      expect(row?.status).toBe('active')
      // The next sweep raises payment 3 (the last discounted one), not another try of payment 2.
      ;(context.client.raiseCharge as unknown as ReturnType<typeof vi.fn>).mockClear()
      context.memory.checkouts.set(checkout.id, { ...paid, nextChargeAt: '2026-10-02T06:00:00.000Z' })
      await context.service.runSweep()
      expect(call(context.client.raiseCharge)).toMatchObject({ paymentId: `sc${hex(checkout.id)}3`, amountMinor: 8000 })
    })
  })
})

describe('the "auto-pay is set up" email (owner 7 Dec)', () => {
  const actor = { id: profileId, email: 'meera@example.com' }
  const hex = (id: string) => id.replace(/-/g, '')
  const call = (fn: unknown, index = 0) => (fn as ReturnType<typeof vi.fn>).mock.calls[index]![0]
  it('goes out once after approval, with Cashfree’s date for the first payment of a plan charged straight away', async () => {
    const context = setup()
    const { service } = context
    const started = await service.startCheckout({ subject, actor, interval: 'month' })
    expect(context.setupMailer).not.toHaveBeenCalled()
    await service.handleWebhook(signed(statusWebhook(`snss_${hex(started.checkoutId)}`, 'ACTIVE')))
    expect(await service.runSweep()).toMatchObject({ setupEmails: 1, failures: 0 })
    expect(await service.runSweep()).toMatchObject({ setupEmails: 0, failures: 0 })
    expect(context.setupMailer).toHaveBeenCalledTimes(1)
    const email = call(context.setupMailer)
    expect(email.subject).toBe('Creator Pro: auto-pay is set up')
    // Owner (31 Dec): a plain purchase now sends its first charge date, so Cashfree takes the refundable ₹1 check;
    // Cashfree's next_schedule_date is the first payment. (A mandate from before the fix keeps the old wording:
    // setup-confirmation.test.ts.)
    expect(email.text).toContain('Your auto-pay for Creator Pro (monthly) is set up.')
    expect(email.text).toContain('1. Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.')
    expect(email.text).toContain('2. Your UPI app shows an auto-pay limit of up to ₹100 per month. That’s the most that can ever be taken, not a charge.')
    expect(email.text).toContain('3. Your first real payment of ₹100 is taken on 3 Oct 2026.')
    expect(email.html).toContain('>₹100</td>')
    expect(email.html).toContain('>3 Oct 2026</td>')
    expect(email.html).toContain('Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.')
    expect(context.log).toHaveBeenCalledWith('billing_setup_email_sent', { checkoutId: started.checkoutId, recipients: 1, skipped: 0 })
    expect(JSON.stringify(context.log.mock.calls)).not.toContain('meera@example.com')
  })

  it('is kept for the next run while email is unavailable, and never sent for a mandate approved over 7 days ago', async () => {
    const context = setup({ mailer: null })
    const { service, memory } = context
    const started = await service.startCheckout({ subject, actor, interval: 'month' })
    await service.handleWebhook(signed(statusWebhook(`snss_${hex(started.checkoutId)}`, 'ACTIVE')))
    expect(await service.runSweep()).toMatchObject({ setupEmails: 0 })
    expect(context.log).toHaveBeenCalledWith('billing_setup_email_mailer_unavailable', { pending: 1 })
    expect(context.repository.markSetupEmailSent).not.toHaveBeenCalled()

    const old = setup()
    const oldStart = await old.service.startCheckout({ subject, actor, interval: 'month' })
    await old.service.handleWebhook(signed(statusWebhook(`snss_${hex(oldStart.checkoutId)}`, 'ACTIVE')))
    const row = old.memory.checkouts.get(oldStart.checkoutId)!
    old.memory.checkouts.set(row.id, { ...row, activatedAt: new Date(NOW.getTime() - 8 * 86_400_000).toISOString() })
    expect(await old.service.runSweep()).toMatchObject({ setupEmails: 0 })
    expect(old.setupMailer).not.toHaveBeenCalled()
    expect(memory.checkouts.size).toBe(1)
  })

  it('before migration 0119 is applied: the job logs one failure and still raises the charge', async () => {
    // Owner (7 Dec): if the app were deployed before 0119, listSetupEmailsDue fails on the missing column. The rest of
    // the hourly run (reconcile, charges, notices) must still happen; the email simply waits for the column.
    const context = setup({ chargeMode: 'merchant' })
    const { service, memory, client, repository } = context
    const checkout: CheckoutRecord = memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-02T06:00:00.000Z', nextChargeAt: '2026-10-02T06:00:00.000Z' })
    memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-05T06:00:00.000Z', cancelAtPeriodEnd: false })
    const missing = new Error('column checkout.setup_email_sent_at does not exist')
    ;(repository.listSetupEmailsDue as ReturnType<typeof vi.fn>).mockRejectedValue(missing)
    await expect(service.runSweep()).resolves.toMatchObject({ chargesRaised: 1, setupEmails: 0, failures: 1 })
    expect(client.raiseCharge).toHaveBeenCalledTimes(1)
    expect(context.log).toHaveBeenCalledWith('billing_setup_email_list_failed', { message: missing.message })
    expect(repository.markSetupEmailSent).not.toHaveBeenCalled()
    expect(context.setupMailer).not.toHaveBeenCalled()
    // A second run is the same: no crash, no retry storm, nothing raised twice.
    await expect(service.runSweep()).resolves.toMatchObject({ chargesRaised: 0, setupEmails: 0, failures: 1 })
    expect(client.raiseCharge).toHaveBeenCalledTimes(1)
  })
})

describe('auto-pay free trials from 1 January 2027 (owner 10 Dec)', () => {
  // 5 Jan 2027, 11:30 IST: after the switch date.
  const AFTER = new Date('2027-01-05T06:00:00.000Z')
  const TRIAL_UNTIL = '2027-02-05T06:00:00.000Z'
  const actor = { id: profileId, email: 'meera@example.com' }
  const idOf = (checkoutId: string) => `snss_${checkoutId.replace(/-/g, '')}`
  const firstChargeAt = (client: ReturnType<typeof fakeClient>, call = 0) => (client.createSubscription as ReturnType<typeof vi.fn>).mock.calls[call]![0].firstChargeAt as Date | null
  const ist = (date: Date) => new Date(date.getTime() + 5.5 * 3600_000).toISOString().replace('Z', '+05:30')
  const status = (checkoutId: string, subscriptionStatus: string, at: Date, nextSchedule: string | null = TRIAL_UNTIL) => signed({
    data: {
      subscription_details: { subscription_id: idOf(checkoutId), cf_subscription_id: 'cf1', subscription_status: subscriptionStatus, next_schedule_date: nextSchedule },
      authorization_details: { authorization_status: subscriptionStatus === 'ACTIVE' ? 'ACTIVE' : 'PENDING', payment_method: 'upi' },
    },
    event_time: ist(at),
    type: 'SUBSCRIPTION_STATUS_CHANGED',
  })
  const payment = (checkoutId: string, paymentStatus: 'SUCCESS' | 'FAILED', at: Date, id = 'trial_p1') => signed({
    data: { subscription_id: idOf(checkoutId), payment_id: id, cf_payment_id: `cf_${id}`, payment_type: 'CHARGE', payment_amount: 100, payment_currency: 'INR', payment_status: paymentStatus, payment_initiated_date: ist(at) },
    event_time: ist(new Date(at.getTime() + 60_000)),
    type: paymentStatus === 'SUCCESS' ? 'SUBSCRIPTION_PAYMENT_SUCCESS' : 'SUBSCRIPTION_PAYMENT_FAILED',
  })
  function trialSetup(options: Parameters<typeof setup>[0] = {}) {
    let clock = AFTER
    const context = setup({ clock: () => clock, storeClock: () => clock, ...options })
    return { ...context, setClock: (next: Date) => { clock = next } }
  }

  it('fixes the free-until date one month from the start of checkout and makes it the first charge; no trial before approval', async () => {
    const { service, client, memory } = trialSetup()
    const started = await service.startCheckout({ subject, actor, interval: 'month', trial: true })
    expect(started).toMatchObject({ trialUntil: TRIAL_UNTIL, startsAt: TRIAL_UNTIL, amountMinor: 10000, coupon: null })
    expect(firstChargeAt(client)).toEqual(new Date(TRIAL_UNTIL))
    // Cashfree charges it by itself on that date (auto mode, a PERIODIC plan), as for every paid plan.
    expect((client.createSubscription as ReturnType<typeof vi.fn>).mock.calls[0]![0]).not.toHaveProperty('authorizationOnly')
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ trialUntil: TRIAL_UNTIL, startsAt: TRIAL_UNTIL, chargeMode: 'auto', replacesCheckoutId: null })
    expect(memory.trials.size).toBe(0)
  })

  it('starts the one trial when the mandate is approved, with Pro until the trial end (+ the usual grace while auto-pay is on)', async () => {
    const { service, memory } = trialSetup()
    const started = await service.startCheckout({ subject, actor, interval: 'month', trial: true })
    await service.handleWebhook(status(started.checkoutId, 'ACTIVE', AFTER))
    const [trial] = [...memory.trials.values()]
    expect(trial).toMatchObject({ terms: 'mandate', checkoutId: started.checkoutId, subject, planCode: 'creator_pro', startedBy: profileId, startedAt: AFTER.toISOString(), endsAt: TRIAL_UNTIL, endedAt: null })
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'active', paidThroughAt: TRIAL_UNTIL, nextChargeAt: TRIAL_UNTIL })
    expect(memory.currentRows(subject)).toEqual([expect.objectContaining({ status: 'active', billingProvider: 'cashfree', providerSubscriptionId: idOf(started.checkoutId), periodEndsAt: '2027-02-08T06:00:00.000Z', cancelAtPeriodEnd: false })])
    expect(memory.audits.filter((entry) => entry.action === 'trial_started')).toEqual([expect.objectContaining({ subjectType: 'plan_trial', details: expect.objectContaining({ terms: 'mandate', checkoutId: started.checkoutId }) })])

    // Reported again (return page, poll, webhook retry): still one trial, nothing else audited.
    await service.handleWebhook(status(started.checkoutId, 'ACTIVE', new Date(AFTER.getTime() + 60_000)))
    await service.refreshCheckout(started.checkoutId, { force: true })
    expect(memory.trials.size).toBe(1)
    expect(memory.audits.some((entry) => entry.action === 'trial_already_used')).toBe(false)
    // The trial is used up: a second trial checkout (or the old trial) is refused.
    await expect(service.startCheckout({ subject, actor, interval: 'month', trial: true })).rejects.toMatchObject({ code: 'already_used' })
  })

  it('takes the first payment on the free-until date; the trial then closes as converted', async () => {
    const { service, memory, setClock } = trialSetup()
    const started = await service.startCheckout({ subject, actor, interval: 'month', trial: true })
    await service.handleWebhook(status(started.checkoutId, 'ACTIVE', AFTER))
    const trialEnd = new Date(TRIAL_UNTIL)
    setClock(trialEnd)
    await service.handleWebhook(payment(started.checkoutId, 'SUCCESS', trialEnd))
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ paidThroughAt: '2027-03-05T06:00:00.000Z', nextChargeAt: '2027-03-05T06:00:00.000Z' })
    expect([...memory.payments.values()]).toEqual([expect.objectContaining({ status: 'success', amountMinor: 10000, periodStart: TRIAL_UNTIL, periodEnd: '2027-03-05T06:00:00.000Z' })])
    const closed = await closeTrialRecord(memory.store, [...memory.trials.values()][0]!, new Date(trialEnd.getTime() + 3600_000))
    expect(closed).toMatchObject({ endedReason: 'converted' })
  })

  it('a failed or abandoned approval starts no trial and uses nothing up: they can try again', async () => {
    const { service, memory, setClock } = trialSetup()
    const first = await service.startCheckout({ subject, actor, interval: 'month', trial: true })
    await service.handleWebhook(status(first.checkoutId, 'LINK_EXPIRED', AFTER, null))
    expect(memory.checkouts.get(first.checkoutId)).toMatchObject({ status: 'failed' })
    expect(memory.trials.size).toBe(0)
    expect(memory.currentRows(subject)).toHaveLength(0)

    setClock(new Date(AFTER.getTime() + 3600_000))
    const second = await service.startCheckout({ subject, actor, interval: 'month', trial: true })
    expect(second.checkoutId).not.toBe(first.checkoutId)
    // A new free-until date, fixed at the new start.
    expect(second.trialUntil).toBe('2027-02-05T07:00:00.000Z')
    await service.handleWebhook(status(second.checkoutId, 'ACTIVE', new Date(AFTER.getTime() + 3600_000), second.trialUntil!))
    expect([...memory.trials.values()]).toEqual([expect.objectContaining({ checkoutId: second.checkoutId, endsAt: '2027-02-05T07:00:00.000Z' })])
  })

  it('turning auto-renew off during the trial charges nothing and keeps Pro exactly until the trial end, then it lapses', async () => {
    const { service, memory, client, setClock } = trialSetup()
    const started = await service.startCheckout({ subject, actor, interval: 'month', trial: true })
    await service.handleWebhook(status(started.checkoutId, 'ACTIVE', AFTER))
    setClock(new Date('2027-01-20T06:00:00.000Z'))
    const result = await service.cancelAutoRenew({ subject, actorProfileId: profileId })
    expect(client.cancelSubscription).toHaveBeenCalledWith(idOf(started.checkoutId))
    expect(result.access).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, periodEndsAt: TRIAL_UNTIL })
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'cancelled' })

    const trialEnd = new Date(TRIAL_UNTIL)
    expect(await memory.store.getCurrentAccess(subject, new Date(trialEnd.getTime() - 1))).not.toBeNull()
    expect(await memory.store.getCurrentAccess(subject, trialEnd)).toBeNull()
    setClock(new Date(trialEnd.getTime() + 3600_000))
    await expect(service.runSweep()).resolves.toMatchObject({ expired: 1 })
    expect(memory.currentRows(subject)).toHaveLength(0)
    expect(client.raiseCharge).not.toHaveBeenCalled()
    expect(memory.payments.size).toBe(0)
    const closed = await closeTrialRecord(memory.store, [...memory.trials.values()][0]!, new Date(trialEnd.getTime() + 3600_000))
    expect(closed).toMatchObject({ endedReason: 'expired' })
  })

  it('a mandate cancelled in the UPI app or bank during the trial (Cashfree CANCELLED) is the same: nothing charged, Pro until the trial end', async () => {
    const { service, memory, client, setClock } = trialSetup()
    const started = await service.startCheckout({ subject, actor, interval: 'month', trial: true })
    await service.handleWebhook(status(started.checkoutId, 'ACTIVE', AFTER))
    const cancelledAt = new Date('2027-01-10T06:00:00.000Z')
    setClock(cancelledAt)
    await expect(service.handleWebhook(status(started.checkoutId, 'CANCELLED', cancelledAt, null))).resolves.toMatchObject({ status: 'handled', changed: true })
    expect(memory.currentRows(subject)).toEqual([expect.objectContaining({ status: 'active', cancelAtPeriodEnd: true, periodEndsAt: TRIAL_UNTIL })])
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'cancelled' })

    setClock(new Date(new Date(TRIAL_UNTIL).getTime() + 60_000))
    await service.runSweep()
    expect(memory.currentRows(subject)).toHaveLength(0)
    expect(memory.payments.size).toBe(0)
    expect(client.raiseCharge).not.toHaveBeenCalled()
    expect(client.cancelSubscription).not.toHaveBeenCalled()
    // Not our cancel: no payment is cancelled either (owner 13 Dec).
    expect(client.cancelSubscriptionPayment).not.toHaveBeenCalled()
  })

  describe('turning auto-renew off also cancels a pending first payment, best effort (owner 13 Dec)', () => {
    const listed = (entries: Array<Record<string, unknown>>) => entries.map((entry) => ({
      paymentId: null, cfPaymentId: null, paymentType: 'CHARGE', amountMinor: 10000, currency: 'INR', scheduledFor: TRIAL_UNTIL, initiatedAt: null, failureReason: null, ...entry,
    }))

    async function approvedTrial(client: ReturnType<typeof fakeClient>) {
      const context = trialSetup({ client })
      const started = await context.service.startCheckout({ subject, actor, interval: 'month', trial: true })
      await context.service.handleWebhook(status(started.checkoutId, 'ACTIVE', AFTER))
      // 4 Feb 2027: the pre-debit notice for 5 Feb is out and Cashfree lists the payment as pending.
      context.setClock(new Date('2027-02-04T06:00:00.000Z'))
      return { ...context, started }
    }

    it('cancels each INITIALIZED or PENDING charge by its payment_id, else its cf_payment_id, after cancelling the mandate', async () => {
      const client = fakeClient({
        listSubscriptionPayments: vi.fn(async () => listed([
          { paymentId: 'auth_1', cfPaymentId: '5001', paymentType: 'AUTH', status: 'SUCCESS', amountMinor: 100 },
          { paymentId: 'trial_first', cfPaymentId: '5002', status: 'PENDING' },
          { paymentId: null, cfPaymentId: '5003', status: 'INITIALIZED' },
          { paymentId: 'old_failed', cfPaymentId: '5004', status: 'FAILED' },
        ])) as never,
      })
      const { service, memory, log, started } = await approvedTrial(client)
      const order: string[] = []
      ;(client.cancelSubscription as ReturnType<typeof vi.fn>).mockImplementation(async () => { order.push('mandate'); return null })
      ;(client.cancelSubscriptionPayment as ReturnType<typeof vi.fn>).mockImplementation(async (_id: string, paymentId: string) => {
        order.push(paymentId)
        return paymentId === '5003' ? { outcome: 'refused', status: null, httpStatus: 400, cashfreeCode: 'payment_not_cancellable' } : { outcome: 'cancelled', status: 'CANCELLED', httpStatus: null, cashfreeCode: null }
      })
      const result = await service.cancelAutoRenew({ subject, actorProfileId: profileId, actorType: 'admin' })
      expect(result.access).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, periodEndsAt: TRIAL_UNTIL })
      expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'cancelled' })
      expect(order).toEqual(['mandate', 'trial_first', '5003'])
      expect(client.cancelSubscriptionPayment).toHaveBeenCalledWith(idOf(started.checkoutId), 'trial_first')
      expect(client.cancelSubscriptionPayment).toHaveBeenCalledWith(idOf(started.checkoutId), '5003')
      expect(log).toHaveBeenCalledWith('billing_trial_payment_cancel', {
        checkoutId: started.checkoutId, pending: 2, cancelled: 1, refused: 1, failed: 0,
        payments: [
          { paymentId: 'trial_first', cfPaymentId: '5002', status: 'PENDING', outcome: 'cancelled', httpStatus: null, cashfreeCode: null },
          { paymentId: '5003', cfPaymentId: '5003', status: 'INITIALIZED', outcome: 'refused', httpStatus: 400, cashfreeCode: 'payment_not_cancellable' },
        ],
      })
      // Ids, statuses and counts only.
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/meera|Meera|@example/)
    })

    it('never fails the cancel: a payments list or a payment cancel that throws is logged and swallowed', async () => {
      const listing = fakeClient({ listSubscriptionPayments: vi.fn(async () => { throw new PaymentProviderError('provider_unreachable') }) as never })
      const first = await approvedTrial(listing)
      await expect(first.service.cancelAutoRenew({ subject, actorProfileId: profileId })).resolves.toMatchObject({ access: { cancelAtPeriodEnd: true } })
      expect(first.memory.checkouts.get(first.started.checkoutId)).toMatchObject({ status: 'cancelled' })
      expect(first.log).toHaveBeenCalledWith('billing_trial_payment_cancel_failed', { checkoutId: first.started.checkoutId, message: 'PaymentProviderError' })
      expect(listing.cancelSubscriptionPayment).not.toHaveBeenCalled()

      const cancelling = fakeClient({
        listSubscriptionPayments: vi.fn(async () => listed([{ paymentId: 'trial_first', cfPaymentId: '5002', status: 'PENDING' }])) as never,
        cancelSubscriptionPayment: vi.fn(async () => { throw new Error('unexpected') }) as never,
      })
      const second = await approvedTrial(cancelling)
      await expect(second.service.cancelAutoRenew({ subject, actorProfileId: profileId })).resolves.toMatchObject({ access: { cancelAtPeriodEnd: true } })
      expect(second.log).toHaveBeenCalledWith('billing_trial_payment_cancel_failed', { checkoutId: second.started.checkoutId, message: 'Error' })

      // Cashfree does not offer the list: nothing to cancel, said once.
      const unlisted = await approvedTrial(fakeClient())
      await expect(unlisted.service.cancelAutoRenew({ subject, actorProfileId: profileId })).resolves.toMatchObject({ access: { cancelAtPeriodEnd: true } })
      expect(unlisted.log).toHaveBeenCalledWith('billing_trial_payment_cancel_skipped', { checkoutId: unlisted.started.checkoutId, reason: 'payments_list_not_offered' })
      expect(unlisted.client.cancelSubscriptionPayment).not.toHaveBeenCalled()
    })

    it('only before the first payment succeeded: not once it is recorded, nor when Cashfree lists it as taken', async () => {
      const paid = fakeClient({ listSubscriptionPayments: vi.fn(async () => listed([{ paymentId: 'next', cfPaymentId: '6001', status: 'PENDING' }])) as never })
      const recorded = await approvedTrial(paid)
      const trialEnd = new Date(TRIAL_UNTIL)
      recorded.setClock(trialEnd)
      await recorded.service.handleWebhook(payment(recorded.started.checkoutId, 'SUCCESS', trialEnd))
      recorded.setClock(new Date('2027-02-20T06:00:00.000Z'))
      await recorded.service.cancelAutoRenew({ subject, actorProfileId: profileId })
      expect(paid.cancelSubscription).toHaveBeenCalled()
      expect(paid.listSubscriptionPayments).not.toHaveBeenCalled()
      expect(paid.cancelSubscriptionPayment).not.toHaveBeenCalled()

      const taken = fakeClient({
        listSubscriptionPayments: vi.fn(async () => listed([
          { paymentId: 'trial_first', cfPaymentId: '5002', status: 'SUCCESS' },
          { paymentId: 'next', cfPaymentId: '6001', status: 'PENDING' },
        ])) as never,
      })
      const reported = await approvedTrial(taken)
      await reported.service.cancelAutoRenew({ subject, actorProfileId: profileId })
      expect(taken.cancelSubscriptionPayment).not.toHaveBeenCalled()
      expect(reported.log).toHaveBeenCalledWith('billing_trial_payment_cancel_skipped', { checkoutId: reported.started.checkoutId, reason: 'first_payment_taken' })
    })

    it('only for an auto-pay trial checkout: turning off auto-renew on a paid plan cancels no payment', async () => {
      const client = fakeClient({ listSubscriptionPayments: vi.fn(async () => listed([{ paymentId: 'renewal', cfPaymentId: '7001', status: 'PENDING' }])) as never })
      const { service } = trialSetup({ client })
      const started = await service.startCheckout({ subject, actor, interval: 'month' })
      await service.handleWebhook(status(started.checkoutId, 'ACTIVE', AFTER, '2027-01-07T06:00:00.000Z'))
      await service.cancelAutoRenew({ subject, actorProfileId: profileId })
      expect(client.cancelSubscription).toHaveBeenCalledWith(idOf(started.checkoutId))
      expect(client.listSubscriptionPayments).not.toHaveBeenCalled()
      expect(client.cancelSubscriptionPayment).not.toHaveBeenCalled()
    })

    it('is unchanged by the cancel of raised coupon charges (live Cashfree test, Dec): a trial Cashfree charges itself takes only this path', async () => {
      const client = fakeClient({ listSubscriptionPayments: vi.fn(async () => listed([{ paymentId: 'trial_first', cfPaymentId: '5002', status: 'PENDING' }])) as never })
      const { service, repository, log, started } = await approvedTrial(client)
      await service.cancelAutoRenew({ subject, actorProfileId: profileId })
      expect(client.cancelSubscriptionPayment).toHaveBeenCalledTimes(1)
      expect(client.cancelSubscriptionPayment).toHaveBeenCalledWith(idOf(started.checkoutId), 'trial_first')
      expect(log).toHaveBeenCalledWith('billing_trial_payment_cancel', expect.objectContaining({ checkoutId: started.checkoutId, pending: 1, cancelled: 1 }))
      expect(repository.listRaisedPendingCharges).not.toHaveBeenCalled()
      expect(log.mock.calls.map(([message]) => message)).not.toContain('billing_raised_charge_cancel')
    })
  })

  it('refuses a trial checkout that is not offered, before anything is set up at Cashfree', async () => {
    // Before the switch date the auto-pay trial is not offered (the no-payment trial still is).
    const before = setup()
    await expect(before.service.startCheckout({ subject, actor, interval: 'month', trial: true })).rejects.toMatchObject({ code: 'mandate_not_offered' })
    expect(before.client.createSubscription).not.toHaveBeenCalled()
    expect(before.memory.checkouts.size).toBe(0)

    const used = trialSetup()
    await used.memory.store.insertTrial({ subject, planCode: 'creator_pro', startedBy: profileId, startedAt: '2026-06-01T00:00:00.000Z', endsAt: '2026-09-01T00:00:00.000Z' })
    await expect(used.service.startCheckout({ subject, actor, interval: 'month', trial: true })).rejects.toBeInstanceOf(TrialNotAvailableError)
    await expect(used.service.startCheckout({ subject, actor, interval: 'month', trial: true })).rejects.toMatchObject({ code: 'already_used' })

    const current = trialSetup()
    current.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: 'snss_paid', periodStartedAt: null, periodEndsAt: '2027-03-01T00:00:00.000Z', cancelAtPeriodEnd: false })
    await expect(current.service.startCheckout({ subject, actor, interval: 'month', trial: true })).rejects.toMatchObject({ code: 'plan_current' })

    const abroad = trialSetup({ outsideIndia: true })
    await expect(abroad.service.startCheckout({ subject, actor, interval: 'month', trial: true })).rejects.toMatchObject({ code: 'outside_india' })
    // Buying directly is still open to them.
    await expect(abroad.service.startCheckout({ subject, actor, interval: 'month' })).resolves.toMatchObject({ startsAt: null })
    for (const context of [used, current, abroad]) expect(context.client.createSubscription).toHaveBeenCalledTimes(context === abroad ? 1 : 0)

    const abroadAllowed = trialSetup({ outsideIndia: true, trialSettings: { trialsOutsideIndia: true } })
    await expect(abroadAllowed.service.startCheckout({ subject, actor, interval: 'month', trial: true })).resolves.toMatchObject({ trialUntil: TRIAL_UNTIL })
  })

  it('offers the owner’s early-access test account the auto-pay trial before the switch date, with the test length when set', async () => {
    const early = setup({ trialSettings: { earlyAccessProfileIds: [profileId] } })
    await expect(early.service.startCheckout({ subject, actor, interval: 'month', trial: true })).resolves.toMatchObject({ trialUntil: '2026-11-01T06:00:00.000Z', startsAt: '2026-11-01T06:00:00.000Z' })

    const short = setup({ trialSettings: { earlyAccessProfileIds: [profileId], testTrialDays: 2 } })
    const started = await short.service.startCheckout({ subject, actor, interval: 'month', trial: true })
    expect(started.trialUntil).toBe('2026-10-03T06:00:00.000Z')
    expect(firstChargeAt(short.client)).toEqual(new Date('2026-10-03T06:00:00.000Z'))

    // The test length is for early access before the switch date only.
    const later = trialSetup({ trialSettings: { earlyAccessProfileIds: [profileId], testTrialDays: 2 } })
    await expect(later.service.startCheckout({ subject, actor, interval: 'month', trial: true })).resolves.toMatchObject({ trialUntil: TRIAL_UNTIL })
  })

  it('a free-month coupon starts after the trial: the first charge moves later, and the preview shows the same date', async () => {
    const { service, client, couponGate, memory } = trialSetup()
    couponGate.add({ code: 'WELCOME3', freeMonths: 3 })
    const preview = await service.previewCoupon({ subject, interval: 'month', code: 'WELCOME3', trial: true })
    expect(preview).toMatchObject({ ok: true, firstChargeAt: '2027-05-05T06:00:00.000Z' })
    // Without the trial the same code would start now.
    await expect(service.previewCoupon({ subject, interval: 'month', code: 'WELCOME3' })).resolves.toMatchObject({ firstChargeAt: '2027-04-05T06:00:00.000Z' })

    const started = await service.startCheckout({ subject, actor, interval: 'month', couponCode: 'WELCOME3', trial: true })
    expect(started).toMatchObject({ trialUntil: TRIAL_UNTIL, startsAt: '2027-05-05T06:00:00.000Z', coupon: { code: 'WELCOME3', freeUntil: '2027-05-05T06:00:00.000Z' } })
    expect(preview.ok && preview.firstChargeAt).toBe(started.startsAt)
    expect(firstChargeAt(client)).toEqual(new Date('2027-05-05T06:00:00.000Z'))

    await service.handleWebhook(status(started.checkoutId, 'ACTIVE', AFTER, '2027-05-05T06:00:00.000Z'))
    expect([...memory.trials.values()]).toEqual([expect.objectContaining({ terms: 'mandate', endsAt: TRIAL_UNTIL })])
    expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ paidThroughAt: '2027-05-05T06:00:00.000Z', nextChargeAt: '2027-05-05T06:00:00.000Z' })
    expect(Date.parse(memory.currentRows(subject)[0]!.periodEndsAt!)).toBeGreaterThanOrEqual(Date.parse('2027-05-05T06:00:00.000Z'))
  })

  it('refuses the coupon preview of a trial that is not offered', async () => {
    const { service, couponGate } = setup()
    couponGate.add({ code: 'WELCOME3', freeMonths: 3 })
    await expect(service.previewCoupon({ subject, interval: 'month', code: 'WELCOME3', trial: true })).rejects.toMatchObject({ code: 'mandate_not_offered' })
  })

  it('a double click reopens the same trial checkout with its original date, and never mixes trial and plain checkouts', async () => {
    const { service, client, setClock } = trialSetup()
    const first = await service.startCheckout({ subject, actor, interval: 'month', trial: true })
    setClock(new Date(AFTER.getTime() + 5 * 60_000))
    const again = await service.startCheckout({ subject, actor, interval: 'month', trial: true })
    expect(again).toMatchObject({ checkoutId: first.checkoutId, trialUntil: TRIAL_UNTIL, startsAt: TRIAL_UNTIL })
    expect(client.createSubscription).toHaveBeenCalledTimes(1)
    // A plain checkout right after is a new one.
    const plain = await service.startCheckout({ subject, actor, interval: 'month' })
    expect(plain.checkoutId).not.toBe(first.checkoutId)
    expect(plain).not.toHaveProperty('trialUntil')

    const other = trialSetup()
    const plainFirst = await other.service.startCheckout({ subject, actor, interval: 'month' })
    const trialAfter = await other.service.startCheckout({ subject, actor, interval: 'month', trial: true })
    expect(trialAfter.checkoutId).not.toBe(plainFirst.checkoutId)
    expect(trialAfter.trialUntil).toBe(TRIAL_UNTIL)
  })
})

describe('a payment is dated when it was charged, not when it was requested (owner 16 Dec)', () => {
  const hex = (id: string) => id.replace(/-/g, '')
  const success = (subscriptionId: string, data: Record<string, unknown>, eventTime: string) => signed({
    data: { subscription_id: subscriptionId, payment_type: 'CHARGE', payment_amount: 100, payment_currency: 'INR', payment_status: 'SUCCESS', ...data },
    event_time: eventTime,
    type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
  })
  const historyOf = (context: ReturnType<typeof setup>, checkout: CheckoutRecord) => buildPlanBillingView({
    plan: 'creator_pro', prices: [monthly], configured: true, now: new Date('2026-11-12T06:00:00.000Z'),
    billing: { access: null, accessIsCurrent: false, checkout: context.memory.checkouts.get(checkout.id)!, pendingCheckout: null, payments: [...context.memory.payments.values()], trial: null },
  }).history
  async function memberHistory(payment: { id: string; amountMinor: number; status: string; paidAt: string | null; scheduledFor: string | null; createdAt: string; periodStart: string | null; periodEnd: string | null }) {
    const entries = await createPaymentHistoryRepository({
      query: async (text) => (text.includes('subscription_payments')
        ? [{ id: payment.id, amount_minor: String(payment.amountMinor), currency: 'INR', status: payment.status, paid_at: payment.paidAt, scheduled_for: payment.scheduledFor, created_at: payment.createdAt, period_start: payment.periodStart, period_end: payment.periodEnd, plan_code: 'creator_pro', billing_interval: 'month' }]
        : []),
    }).listForProfile(profileId)
    return paymentHistoryRows(entries)[0]!
  }

  it('auto mode: requested two days ahead, taken on the scheduled day: paid and the period start on that day; the renewal continues from paid-through', async () => {
    const context = setup()
    const checkout = context.memory.seedCheckout({ price: monthly, subject, status: 'active', nextChargeAt: '2026-10-10T00:30:00.000Z' })
    await context.service.handleWebhook(success(checkout.providerSubscriptionId, {
      payment_id: 'auto_p1', cf_payment_id: '7001', payment_initiated_date: '2026-10-08T06:00:00+05:30', payment_schedule_date: '2026-10-10T06:00:00+05:30',
    }, '2026-10-10T10:15:00+05:30'))
    const [first] = [...context.memory.payments.values()]
    expect(first).toMatchObject({ status: 'success', paidAt: '2026-10-10T04:45:00.000Z', periodStart: '2026-10-10T00:30:00.000Z', periodEnd: '2026-11-10T00:30:00.000Z' })
    expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ paidThroughAt: '2026-11-10T00:30:00.000Z', nextChargeAt: '2026-11-10T00:30:00.000Z' })
    expect(historyOf(context, checkout)[0]).toMatchObject({ date: '10 Oct 2026', description: 'Creator Pro · monthly · 10 Oct 2026 – 10 Nov 2026', status: 'Paid' })
    expect(await memberHistory(first!)).toMatchObject({ date: '10 Oct 2026', item: 'Creator Pro · monthly · 10 Oct 2026 – 10 Nov 2026' })

    // The next month, taken late in the scheduled day: the period still starts at paid-through, so no hours (and over
    // the months no days) are added or lost.
    await context.service.handleWebhook(success(checkout.providerSubscriptionId, {
      payment_id: 'auto_p2', cf_payment_id: '7002', payment_initiated_date: '2026-11-08T06:00:00+05:30', payment_schedule_date: '2026-11-10T06:00:00+05:30',
    }, '2026-11-10T21:40:00+05:30'))
    const second = [...context.memory.payments.values()].find((payment) => payment.providerPaymentId === 'auto_p2')
    expect(second).toMatchObject({ paidAt: '2026-11-10T16:10:00.000Z', periodStart: '2026-11-10T00:30:00.000Z', periodEnd: '2026-12-10T00:30:00.000Z' })
    expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ paidThroughAt: '2026-12-10T00:30:00.000Z' })
  })

  it('merchant mode: raised a day ahead, taken just after midnight IST on the due day: paid and the period start on the due day', async () => {
    const context = setup()
    // Due at 00:00 IST on 10 Oct, which is still 9 Oct in UTC.
    const due = '2026-10-09T18:30:00.000Z'
    const checkout = context.memory.seedCheckout({ price: monthly, subject, status: 'active', chargeMode: 'merchant', nextChargeAt: due })
    const paymentId = `sc${hex(checkout.id)}1`
    // The charge the job raised (and stored) on 9 Oct for 10 Oct.
    context.memory.payments.set('raised-1', {
      id: 'raised-1', checkoutId: checkout.id, subject, providerPaymentId: paymentId, cfPaymentId: 'cf_m1', paymentType: 'CHARGE', amountMinor: 10000, currency: 'INR',
      status: 'pending', rawStatus: 'PENDING', failureReason: null, periodStart: null, periodEnd: null, scheduledFor: due, paidAt: null,
      createdAt: '2026-10-08T18:40:00.000Z', updatedAt: '2026-10-08T18:40:00.000Z',
    })
    // Cashfree's success names no schedule date: the due date is the one stored when the charge was raised.
    await context.service.handleWebhook(success(checkout.providerSubscriptionId, {
      payment_id: paymentId, cf_payment_id: 'cf_m1', payment_initiated_date: '2026-10-09T00:10:00+05:30',
    }, '2026-10-10T00:20:00+05:30'))
    const paid = context.memory.payments.get('raised-1')!
    expect(paid).toMatchObject({ status: 'success', paidAt: '2026-10-09T18:50:00.000Z', periodStart: due, periodEnd: '2026-11-09T18:30:00.000Z' })
    expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ paidThroughAt: '2026-11-09T18:30:00.000Z', nextChargeAt: '2026-11-09T18:30:00.000Z' })
    // The UTC date (9 Oct) and the request date (9 Oct) are not what the member sees.
    expect(historyOf(context, checkout)[0]).toMatchObject({ date: '10 Oct 2026', description: 'Creator Pro · monthly · 10 Oct 2026 – 10 Nov 2026', status: 'Paid' })
    expect(await memberHistory(paid)).toMatchObject({ date: '10 Oct 2026' })
  })
})

describe('the first charge date of a plain purchase (owner 31 Dec)', () => {
  const actor = { id: profileId, email: 'meera@example.com' }
  const call = (fn: unknown, index = 0) => (fn as ReturnType<typeof vi.fn>).mock.calls[index]![0]
  const hex = (id: string) => id.replace(/-/g, '')

  it('sends T+1, or T+2 from 9 PM IST, saves it as the date shown before approval, and marks the mandate', async () => {
    const cases: Array<[string, string]> = [
      // 11:30 IST: the next day, same time (+15 minutes).
      ['2026-10-01T06:00:00.000Z', '2026-10-02T06:15:00.000Z'],
      // 20:59 IST: still T+1.
      ['2026-10-01T15:29:00.000Z', '2026-10-02T15:44:00.000Z'],
      // 21:00 IST: T+2.
      ['2026-10-01T15:30:00.000Z', '2026-10-03T15:45:00.000Z'],
      // 23:55 IST: T+2, never past the end of that IST day.
      ['2026-10-01T18:25:00.000Z', '2026-10-03T18:29:59.000Z'],
      // 00:10 IST (still the previous UTC day): T+1 in India.
      ['2026-09-30T18:40:00.000Z', '2026-10-01T18:55:00.000Z'],
    ]
    for (const [at, expected] of cases) {
      const { service, client, memory } = setup({ clock: () => new Date(at) })
      const started = await service.startCheckout({ subject, actor, interval: 'year' })
      expect(call(client.createSubscription).firstChargeAt).toEqual(new Date(expected))
      expect(call(client.createSubscription)).not.toHaveProperty('authorizationOnly')
      expect(started.firstChargeAt).toBe(expected)
      expect(memory.checkouts.get(started.checkoutId)).toMatchObject({ startsAt: null, nextChargeAt: expected, chargeMode: 'auto' })
      expect(await memory.store.firstChargeTimeSent(started.checkoutId)).toBe(expected)
    }
  })

  it('leaves trials, coupons, renewals over a current plan and admin test prices exactly as before', async () => {
    // Renewal over a current plan: its own start date, no plain date, no mark.
    const renewal = setup()
    const paid = renewal.memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-20T00:00:00.000Z' })
    renewal.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: paid.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-23T00:00:00.000Z', cancelAtPeriodEnd: false })
    const switched = await renewal.service.startCheckout({ subject, actor, interval: 'year' })
    expect(call(renewal.client.createSubscription).firstChargeAt).toEqual(new Date('2026-10-20T00:00:00.000Z'))
    expect(switched).not.toHaveProperty('firstChargeAt')
    expect(renewal.memory.checkouts.get(switched.checkoutId)?.nextChargeAt).toBeNull()
    expect(await renewal.memory.store.firstChargeTimeSent(switched.checkoutId)).toBeNull()

    // A plan given by the team that ends within a day (owner 31 Dec, second part): now sent with Cashfree's earliest
    // date too (it is after the grant ends), with the mark; no Cashfree mandate to check.
    const ending = setup()
    ending.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'admin', providerSubscriptionId: null, periodStartedAt: null, periodEndsAt: new Date(NOW.getTime() + 3_600_000).toISOString(), cancelAtPeriodEnd: false })
    const afterGrant = await ending.service.startCheckout({ subject, actor, interval: 'month' })
    expect(call(ending.client.createSubscription).firstChargeAt).toEqual(new Date('2026-10-02T06:15:00.000Z'))
    expect(await ending.memory.store.firstChargeTimeSent(afterGrant.checkoutId)).toBe('2026-10-02T06:15:00.000Z')
    expect(ending.client.listSubscriptionPayments).not.toHaveBeenCalled()

    // A free-time coupon: its own date.
    const withCoupon = setup()
    withCoupon.couponGate.add({ code: 'WELCOME3', freeMonths: 3 })
    const couponed = await withCoupon.service.startCheckout({ subject, actor, interval: 'month', couponCode: 'WELCOME3' })
    expect(call(withCoupon.client.createSubscription).firstChargeAt).toEqual(new Date('2027-01-01T06:00:00.000Z'))
    expect(await withCoupon.memory.store.firstChargeTimeSent(couponed.checkoutId)).toBeNull()

    // An admin-only daily test price: unchanged (no date sent).
    const admin = setup()
    const test = await admin.service.startCheckout({ subject, actor, interval: 'day', allowAdminOnlyPrices: true })
    expect(call(admin.client.createSubscription).firstChargeAt).toBeNull()
    expect(test).not.toHaveProperty('firstChargeAt')
  })

  it('a double click reopens the same setup with its date; a setup started before the fix is never reopened', async () => {
    const { service, client, memory } = setup()
    const first = await service.startCheckout({ subject, actor, interval: 'year' })
    const again = await service.startCheckout({ subject, actor, interval: 'year' })
    expect(again).toMatchObject({ checkoutId: first.checkoutId, firstChargeAt: first.firstChargeAt })
    expect(client.createSubscription).toHaveBeenCalledTimes(1)

    // An unfinished setup from before the fix (no date): a new one is made, with a date.
    const old = setup()
    old.memory.seedCheckout({ price: yearly, subject, status: 'created' })
    const fresh = await old.service.startCheckout({ subject, actor, interval: 'year' })
    expect(old.client.createSubscription).toHaveBeenCalledTimes(1)
    expect(fresh.firstChargeAt).toBe('2026-10-02T06:15:00.000Z')
    expect(memory.checkouts.size).toBe(1)
  })

  it('after approval: Cashfree’s date, the waiting days once, the ₹1 check in the email, and the job never raises a charge', async () => {
    const context = setup()
    const { service, client, memory } = context
    const started = await service.startCheckout({ subject, actor, interval: 'month' })
    await service.handleWebhook(signed(statusWebhook(`snss_${hex(started.checkoutId)}`, 'ACTIVE')))
    const approved = memory.checkouts.get(started.checkoutId)!
    // Cashfree's next_schedule_date replaces the date sent.
    expect(approved.nextChargeAt).toBe('2026-10-03T06:00:00.000Z')
    const access = [...memory.access.values()][0]!
    expect(access.periodEndsAt).toBe('2026-10-06T06:00:00.000Z')

    expect(await service.runSweep()).toMatchObject({ setupEmails: 1, chargesRaised: 0 })
    const email = call(context.setupMailer)
    expect(email.text).toContain('1. Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.')
    expect(email.text).toContain('Your first real payment of ₹100 is taken on 3 Oct 2026.')
    expect(client.raiseCharge).not.toHaveBeenCalled()
  })
})

describe('first charge date over a current plan: plan changes within a day and "Use a different payment method" (owner 31 Dec, second part)', () => {
  // NOW is 1 Oct 2026, 11:30 IST: Cashfree's earliest is 2 Oct 2026, 11:45 IST (06:15Z).
  const EARLIEST = '2026-10-02T06:15:00.000Z'
  const actor = { id: profileId, email: 'meera@example.com' }
  const hex = (id: string) => id.replace(/-/g, '')
  const call = (fn: unknown, index = 0) => (fn as ReturnType<typeof vi.fn>).mock.calls[index]![0]
  const listed = (client: ReturnType<typeof fakeClient>) => client.listSubscriptionPayments as unknown as ReturnType<typeof vi.fn>
  const ist = (date: Date) => new Date(date.getTime() + 5.5 * 3600_000).toISOString().replace('Z', '+05:30')
  const charge = (subscriptionId: string, paymentId: string, at: Date, paymentStatus: 'SUCCESS' | 'FAILED' = 'SUCCESS', scheduledFor: Date | null = null, rupees = 100) => signed({
    data: {
      subscription_id: subscriptionId, payment_id: paymentId, cf_payment_id: `cf_${paymentId}`, payment_type: 'CHARGE', payment_amount: rupees, payment_currency: 'INR',
      payment_status: paymentStatus, payment_initiated_date: ist(new Date(at.getTime() - 86_400_000)), ...(scheduledFor ? { payment_schedule_date: ist(scheduledFor) } : {}),
    },
    event_time: ist(at),
    type: paymentStatus === 'SUCCESS' ? 'SUBSCRIPTION_PAYMENT_SUCCESS' : 'SUBSCRIPTION_PAYMENT_FAILED',
  })

  /** A Creator Pro monthly mandate whose last renewal failed: the plan is past due, within its grace. */
  function pastDue(context: ReturnType<typeof setup>, options: { chargeMode?: 'auto' | 'merchant' } = {}) {
    const merchant = options.chargeMode === 'merchant'
    const checkout = context.memory.seedCheckout({
      price: monthly, subject, status: 'on_hold', paidThroughAt: '2026-09-30T06:00:00.000Z', nextChargeAt: '2026-09-30T06:00:00.000Z',
      ...(merchant ? { chargeMode: 'merchant' as const, couponAmountMinor: 8000, couponPayments: 3 } : {}),
    })
    const access = context.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'past_due', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-03T06:00:00.000Z', cancelAtPeriodEnd: false })
    context.memory.payments.set('failed-renewal', {
      id: 'failed-renewal', checkoutId: checkout.id, subject, providerPaymentId: merchant ? `sc${hex(checkout.id)}2` : 'cf_auto_2', cfPaymentId: 'cffailed2', paymentType: 'CHARGE',
      amountMinor: merchant ? 8000 : 10000, currency: 'INR', status: 'failed', rawStatus: 'FAILED', failureReason: 'Insufficient funds', periodStart: null, periodEnd: null,
      scheduledFor: '2026-09-30T06:00:00.000Z', paidAt: null, createdAt: '2026-09-30T06:00:00.000Z', updatedAt: '2026-09-30T06:00:00.000Z',
    })
    listed(context.client).mockResolvedValue([{ paymentId: 'cf_auto_2', cfPaymentId: 'cffailed2', paymentType: 'CHARGE', status: 'FAILED', amountMinor: 10000, currency: 'INR', scheduledFor: '2026-09-30T06:00:00.000Z', initiatedAt: '2026-09-28T06:00:00.000Z', failureReason: 'Insufficient funds' }])
    return { checkout, access }
  }

  describe('"Use a different payment method" on a past-due plan', () => {
    it('sends Cashfree’s earliest first charge date with the ₹1 check, after making sure the old mandate takes nothing', async () => {
      const context = setup()
      const { checkout } = pastDue(context)
      const started = await context.service.startCheckout({ subject, actor, interval: 'month' })
      expect(listed(context.client)).toHaveBeenCalledWith(checkout.providerSubscriptionId)
      expect(call(context.client.createSubscription)).toMatchObject({ firstChargeAt: new Date(EARLIEST) })
      expect(call(context.client.createSubscription)).not.toHaveProperty('authorizationOnly')
      expect(started).toMatchObject({ firstChargeAt: EARLIEST, startsAt: null })
      expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ replacesCheckoutId: checkout.id, nextChargeAt: EARLIEST, chargeMode: 'auto' })
      expect(await context.memory.store.firstChargeTimeSent(started.checkoutId)).toBe(EARLIEST)
      // A double click reopens the same setup.
      await expect(context.service.startCheckout({ subject, actor, interval: 'month' })).resolves.toMatchObject({ checkoutId: started.checkoutId, firstChargeAt: EARLIEST })
      expect(context.client.createSubscription).toHaveBeenCalledTimes(1)
    })

    it('on approval replaces and cancels the old mandate, never shortens access, and the first payment pays the overdue month once', async () => {
      const context = setup()
      const { checkout, access } = pastDue(context)
      const started = await context.service.startCheckout({ subject, actor, interval: 'month' })
      const newId = `snss_${hex(started.checkoutId)}`
      await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE')))
      expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced' })
      expect(context.client.cancelSubscription).toHaveBeenCalledWith(checkout.providerSubscriptionId)
      const linked = context.memory.access.get(access.id)!
      expect(linked).toMatchObject({ providerSubscriptionId: newId, status: 'past_due' })
      expect(Date.parse(linked.periodEndsAt!)).toBeGreaterThanOrEqual(Date.parse(access.periodEndsAt!))

      // Cashfree takes the first payment on its date: the plan is active again, paid a month from then, once.
      const takenAt = new Date('2026-10-03T06:00:00.000Z')
      await context.service.handleWebhook(charge(newId, 'new_p1', takenAt, 'SUCCESS', takenAt))
      await context.service.handleWebhook(charge(newId, 'new_p1', takenAt, 'SUCCESS', takenAt))
      expect(context.memory.access.get(access.id)).toMatchObject({ status: 'active', periodEndsAt: '2026-11-06T06:00:00.000Z' })
      expect([...context.memory.payments.values()].filter((row) => row.checkoutId === started.checkoutId && row.status === 'success')).toHaveLength(1)
      // The old mandate is never charged by us (it is Cashfree's, and cancelled).
      await context.service.runSweep()
      expect(context.client.raiseCharge).not.toHaveBeenCalled()
    })

    it('is refused while a payment on the old mandate is still being processed, here or at Cashfree, or Cashfree can’t be asked', async () => {
      const refusals: string[] = []
      for (const variant of ['ours_pending', 'cashfree_pending', 'cashfree_success_unrecorded', 'cashfree_unreachable', 'cashfree_no_list'] as const) {
        const context = setup()
        const { checkout } = pastDue(context)
        if (variant === 'ours_pending') context.memory.payments.set('retry', { ...context.memory.payments.get('failed-renewal')!, id: 'retry', providerPaymentId: 'cf_auto_2r', cfPaymentId: null, status: 'pending', rawStatus: 'PENDING' })
        if (variant === 'cashfree_pending' || variant === 'cashfree_success_unrecorded') {
          listed(context.client).mockResolvedValue([{ paymentId: 'cf_auto_3', cfPaymentId: 'cf3', paymentType: 'CHARGE', status: variant === 'cashfree_pending' ? 'PENDING' : 'SUCCESS', amountMinor: 10000, currency: 'INR', scheduledFor: null, initiatedAt: null, failureReason: null }])
        }
        if (variant === 'cashfree_unreachable') listed(context.client).mockRejectedValue(new PaymentProviderError('provider_unreachable'))
        if (variant === 'cashfree_no_list') listed(context.client).mockResolvedValue(null)
        const refused = await context.service.startCheckout({ subject, actor, interval: 'month' }).catch((error: unknown) => error)
        expect(refused).toBeInstanceOf(PlanChangeNotNowError)
        refusals.push((refused as PlanChangeNotNowError).code)
        expect(context.client.createSubscription).not.toHaveBeenCalled()
        expect([...context.memory.checkouts.values()].filter((row) => row.id !== checkout.id)).toEqual([])
        expect(JSON.stringify(context.log.mock.calls)).not.toMatch(/@|Meera/)
      }
      expect(refusals).toEqual(['payment_in_progress', 'payment_in_progress', 'payment_in_progress', 'payment_unconfirmed', 'payment_unconfirmed'])
    })

    it('a coupon plan charged by Sea N Shore: the job holds its one retry while the new setup is open, and goes ahead if it is abandoned', async () => {
      const context = setup()
      const { checkout } = pastDue(context, { chargeMode: 'merchant' })
      context.repository.listChargesDue.mockImplementation((async () => [...context.memory.checkouts.values()]
        .filter((row) => ['active', 'on_hold'].includes(row.status) && row.chargeMode === 'merchant')
        .map((row) => ({ checkout: row, paidCycles: 1 }))) as never)
      listed(context.client).mockResolvedValue([{ paymentId: `sc${hex(checkout.id)}2`, cfPaymentId: 'cffailed2', paymentType: 'CHARGE', status: 'FAILED', amountMinor: 8000, currency: 'INR', scheduledFor: null, initiatedAt: null, failureReason: 'Insufficient funds' }])
      // Cashfree: the old mandate is on hold, the new one waits for approval until the member gives up.
      let abandoned = false
      ;(context.client.getSubscription as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) => ({
        subscriptionId: id, cfSubscriptionId: 'cf1', sessionId: null, nextScheduleDate: null, firstChargeTime: null, paymentMethod: 'upi',
        ...(id === checkout.providerSubscriptionId ? { status: 'ON_HOLD', authorizationStatus: 'ACTIVE' } : { status: abandoned ? 'LINK_EXPIRED' : 'INITIALIZED', authorizationStatus: 'PENDING' }),
      }))
      const started = await context.service.startCheckout({ subject, actor, interval: 'month' })
      expect(call(context.client.createSubscription)).toMatchObject({ firstChargeAt: new Date(EARLIEST) })
      await context.service.runSweep()
      await context.service.runSweep()
      expect(context.client.raiseCharge).not.toHaveBeenCalled()
      // The member gives up: the setup fails at Cashfree, and the one retry is raised on the next run.
      abandoned = true
      await context.service.refreshCheckout(started.checkoutId, { force: true })
      expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'failed' })
      await context.service.runSweep()
      expect(call(context.client.raiseCharge)).toMatchObject({ paymentId: `sc${hex(checkout.id)}2r` })
    })

    describe('an old-mandate payment during the change (owner 31 Dec: cancel the new mandate and keep the old one)', () => {
      const listedRow = (status: string) => ({ paymentId: 'cf_auto_2', cfPaymentId: 'cffailed2', paymentType: 'CHARGE' as const, status, amountMinor: 10000, currency: 'INR', scheduledFor: '2026-09-30T06:00:00.000Z', initiatedAt: '2026-09-28T06:00:00.000Z', completedAt: null, failureReason: null })
      const cancelled = (context: ReturnType<typeof setup>) => (context.client.cancelSubscription as unknown as ReturnType<typeof vi.fn>).mock.calls.map((args) => args[0])
      const attention = (context: ReturnType<typeof setup>) => context.log.mock.calls.filter(([event]) => event === BILLING_ATTENTION_LOG).map(([, details]) => (details as { reason: string }).reason)
      const subscriptionStatus = (context: ReturnType<typeof setup>, statuses: Record<string, string>) => {
        ;(context.client.getSubscription as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) => ({
          subscriptionId: id, cfSubscriptionId: 'cf1', sessionId: null, nextScheduleDate: null, firstChargeTime: null, paymentMethod: 'upi',
          status: statuses[id] ?? 'ACTIVE', authorizationStatus: 'ACTIVE',
        }))
      }

      /** Past due; the member starts "Use a different payment method"; Cashfree's own retry on the old mandate then goes through. */
      async function oldPaidWhileWaiting(context: ReturnType<typeof setup>) {
        const { checkout, access } = pastDue(context)
        const started = await context.service.startCheckout({ subject, actor, interval: 'month' })
        const retriedAt = new Date('2026-10-01T09:00:00.000Z')
        await context.service.handleWebhook(charge(checkout.providerSubscriptionId, 'cf_auto_2', retriedAt, 'SUCCESS', new Date('2026-09-30T06:00:00.000Z')))
        const paidByOld = context.memory.checkouts.get(checkout.id)!.paidThroughAt!
        expect(Date.parse(paidByOld)).toBeGreaterThan(Date.parse('2026-10-30T00:00:00.000Z'))
        return { checkout, access, started, newId: `snss_${hex(started.checkoutId)}`, paidByOld }
      }

      it('rule 1 and 3: Cashfree confirms the old payment succeeded: the new mandate is cancelled, the old one keeps its paid month and auto-renew, also when the approval comes again', async () => {
        const context = setup()
        const { checkout, access, started, newId, paidByOld } = await oldPaidWhileWaiting(context)
        listed(context.client).mockResolvedValue([listedRow('SUCCESS')])
        await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE')))

        expect(listed(context.client)).toHaveBeenLastCalledWith(checkout.providerSubscriptionId)
        expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'replaced', activatedAt: null, providerStatus: 'CANCELLED' })
        expect(isSetAsideForEarlierPayment(context.memory.checkouts.get(started.checkoutId)!)).toBe(true)
        expect(cancelled(context)).toEqual([newId])
        // The old mandate: untouched, paid to the date its payment bought, still renewing; access stays on it.
        expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ paidThroughAt: paidByOld })
        expect(context.memory.checkouts.get(checkout.id)!.status).not.toBe('replaced')
        expect(context.memory.access.get(access.id)).toMatchObject({ providerSubscriptionId: checkout.providerSubscriptionId, status: 'active', cancelAtPeriodEnd: false })
        expect(Date.parse(context.memory.access.get(access.id)!.periodEndsAt!)).toBeGreaterThanOrEqual(Date.parse(paidByOld))
        expect(context.memory.audits.filter((entry) => entry.action === SET_ASIDE_FOR_EARLIER_PAYMENT)).toEqual([
          expect.objectContaining({ subjectId: started.checkoutId, details: expect.objectContaining({ keptCheckoutId: checkout.id }) }),
        ])
        expect(context.memory.audits.some((entry) => entry.action === 'first_charge_before_paid_through')).toBe(false)

        // The approval reported again (a later webhook, the status check, the billing job): nothing more changes.
        await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE', '2026-10-01T12:30:00+05:30')))
        await context.service.refreshCheckout(started.checkoutId, { force: true })
        await context.service.runSweep()
        expect(cancelled(context).every((id) => id === newId)).toBe(true)
        expect(context.memory.checkouts.get(checkout.id)!.status).not.toBe('replaced')
        expect(context.memory.access.get(access.id)).toMatchObject({ providerSubscriptionId: checkout.providerSubscriptionId, cancelAtPeriodEnd: false })
        expect(context.memory.audits.filter((entry) => entry.action === SET_ASIDE_FOR_EARLIER_PAYMENT)).toHaveLength(1)
        expect(context.client.raiseCharge).not.toHaveBeenCalled()
        expect(attention(context)).toEqual([])
      })

      it('rule 1: a payment Cashfree shows as pending, failed or not at all is not enough: the new mandate is approved as usual', async () => {
        for (const variant of ['PENDING', 'FAILED', 'not_listed'] as const) {
          const context = setup()
          const { checkout, access, started, newId, paidByOld } = await oldPaidWhileWaiting(context)
          listed(context.client).mockResolvedValue(variant === 'not_listed' ? [] : [listedRow(variant)])
          await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE')))

          expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'active' })
          expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced' })
          expect(cancelled(context)).toEqual([checkout.providerSubscriptionId])
          expect(context.memory.access.get(access.id)).toMatchObject({ providerSubscriptionId: newId })
          expect(context.memory.audits.filter((entry) => entry.action === EARLIER_PAYMENT_NOT_KEPT)).toEqual([
            expect.objectContaining({ subjectId: started.checkoutId, details: expect.objectContaining({ reason: variant === 'not_listed' ? 'payment_not_listed' : `payment_${variant.toLowerCase()}` }) }),
          ])
          // As before: the new first payment pays the month after the one the old payment bought, and it is flagged.
          expect(context.memory.audits.filter((entry) => entry.action === 'first_charge_before_paid_through')).toHaveLength(1)
          expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ paidThroughAt: paidByOld })
          const takenAt = new Date('2026-10-03T06:00:00.000Z')
          await context.service.handleWebhook(charge(newId, 'new_p1', takenAt, 'SUCCESS', takenAt))
          expect([...context.memory.payments.values()].find((row) => row.providerPaymentId === 'new_p1')!.periodStart).toBe(paidByOld)
        }
      })

      it('rule 1: our own record of the old payment still pending: Cashfree is not even asked, the setup goes ahead as usual', async () => {
        const context = setup()
        const { checkout } = pastDue(context)
        const started = await context.service.startCheckout({ subject, actor, interval: 'month' })
        context.memory.payments.set('failed-renewal', { ...context.memory.payments.get('failed-renewal')!, status: 'pending', rawStatus: 'PENDING', failureReason: null, updatedAt: NOW.toISOString() })
        const asked = listed(context.client).mock.calls.length
        const newId = `snss_${hex(started.checkoutId)}`
        await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE')))
        expect(listed(context.client).mock.calls.length).toBe(asked)
        expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'active' })
        expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced' })
        expect(context.memory.audits.some((entry) => entry.action === SET_ASIDE_FOR_EARLIER_PAYMENT || entry.action === EARLIER_PAYMENT_NOT_KEPT)).toBe(false)
      })

      it('rule 1: Cashfree can’t be asked: nothing is decided or cancelled, the team is alerted, and the next check decides', async () => {
        const context = setup()
        const { checkout, access, started, newId } = await oldPaidWhileWaiting(context)
        listed(context.client).mockRejectedValue(new PaymentProviderError('provider_unreachable'))
        await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE')))
        expect(context.memory.checkouts.get(started.checkoutId)!.activatedAt).toBeNull()
        expect(context.memory.checkouts.get(started.checkoutId)!.status).not.toBe('replaced')
        expect(context.memory.checkouts.get(checkout.id)!.status).not.toBe('replaced')
        expect(context.memory.access.get(access.id)).toMatchObject({ providerSubscriptionId: checkout.providerSubscriptionId })
        expect(cancelled(context)).toEqual([])
        expect(attention(context)).toEqual(['earlier_payment_unconfirmed'])

        listed(context.client).mockResolvedValue([listedRow('SUCCESS')])
        await context.service.refreshCheckout(started.checkoutId, { force: true })
        expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'replaced', activatedAt: null })
        expect(cancelled(context)).toEqual([newId])
      })

      it('rule 2: cancelling the new mandate fails: the team is alerted every time, the billing job retries until Cashfree cancels it, and the old one is never cancelled', async () => {
        const context = setup()
        const { checkout, access, started, newId } = await oldPaidWhileWaiting(context)
        listed(context.client).mockResolvedValue([listedRow('SUCCESS')])
        const cancel = context.client.cancelSubscription as unknown as ReturnType<typeof vi.fn>
        cancel.mockRejectedValueOnce(new PaymentProviderError('provider_unreachable')).mockRejectedValueOnce(new PaymentProviderError('provider_unreachable'))
        await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE')))
        expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'replaced', activatedAt: null })
        expect(context.memory.checkouts.get(started.checkoutId)!.providerStatus).not.toBe('CANCELLED')
        expect(attention(context)).toEqual(['set_aside_mandate_cancel_failed'])
        expect(context.memory.audits.filter((entry) => entry.action === 'set_aside_mandate_cancel_failed')).toHaveLength(1)

        await context.service.runSweep() // fails again: alerted again
        expect(attention(context)).toEqual(['set_aside_mandate_cancel_failed', 'set_aside_mandate_cancel_failed'])
        await context.service.runSweep() // goes through
        expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'replaced', providerStatus: 'CANCELLED' })
        expect(cancelled(context).every((id) => id === newId)).toBe(true)
        expect(cancelled(context)).toHaveLength(3)
        expect(context.memory.checkouts.get(checkout.id)!.status).not.toBe('replaced')
        expect(context.memory.access.get(access.id)).toMatchObject({ providerSubscriptionId: checkout.providerSubscriptionId, status: 'active', cancelAtPeriodEnd: false })

        // If Cashfree charged the new mandate before it was cancelled: no second period, kept for a refund, team alerted.
        const before = context.memory.access.get(access.id)!.periodEndsAt
        const takenAt = new Date('2026-10-02T06:15:00.000Z')
        await context.service.handleWebhook(charge(newId, 'new_p1', takenAt, 'SUCCESS', takenAt))
        expect(context.memory.access.get(access.id)!.periodEndsAt).toBe(before)
        expect(context.memory.audits.filter((entry) => entry.action === 'charge_on_replaced_mandate')).toHaveLength(1)
        expect(attention(context)).toContain('charge_on_set_aside_mandate')
        expect(JSON.stringify(context.log.mock.calls)).not.toMatch(/@|Meera/)
      })

      it('rule 3: the old mandate already closed: the new mandate is kept (usual replacement) and no money moves', async () => {
        for (const variant of ['closed_here', 'closed_at_cashfree'] as const) {
          const context = setup()
          const { checkout, access, started, newId } = await oldPaidWhileWaiting(context)
          listed(context.client).mockResolvedValue([listedRow('SUCCESS')])
          if (variant === 'closed_here') context.memory.checkouts.set(checkout.id, { ...context.memory.checkouts.get(checkout.id)!, status: 'cancelled', cancelledAt: NOW.toISOString() })
          else subscriptionStatus(context, { [checkout.providerSubscriptionId]: 'CANCELLED' })
          await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE')))
          expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'active' })
          expect(cancelled(context)).not.toContain(newId)
          expect(context.memory.access.get(access.id)).toMatchObject({ providerSubscriptionId: newId })
          expect(context.memory.audits.some((entry) => entry.action === SET_ASIDE_FOR_EARLIER_PAYMENT)).toBe(false)
          if (variant === 'closed_at_cashfree') {
            expect(context.memory.audits.filter((entry) => entry.action === EARLIER_PAYMENT_NOT_KEPT)).toEqual([expect.objectContaining({ details: expect.objectContaining({ reason: 'earlier_mandate_cancelled' }) })])
          }
          expect(context.client.raiseCharge).not.toHaveBeenCalled()
          expect(context.client.cancelSubscriptionPayment).not.toHaveBeenCalled()
        }
      })

      it('rule 4: afterwards "Use a different payment method" on the paid-up plan starts when this period ends (its first charge is the paid-to date)', async () => {
        const context = setup()
        const { checkout, started: setAside, newId, paidByOld } = await oldPaidWhileWaiting(context)
        listed(context.client).mockResolvedValue([listedRow('SUCCESS')])
        await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE')))
        expect(context.memory.checkouts.get(setAside.checkoutId)).toMatchObject({ status: 'replaced' })
        context.memory.checkouts.set(checkout.id, { ...context.memory.checkouts.get(checkout.id)!, status: 'active', nextChargeAt: paidByOld })

        // The same plan on auto-renew is still refused without the payment method change, as before.
        await expect(context.service.startCheckout({ subject, actor, interval: 'month' })).rejects.toBeInstanceOf(AlreadySubscribedError)
        const changed = await context.service.startCheckout({ subject, actor, interval: 'month', paymentMethodChange: true })
        const sent = (context.client.createSubscription as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0]
        expect(sent).toMatchObject({ firstChargeAt: new Date(paidByOld) })
        expect(changed).toMatchObject({ startsAt: paidByOld })
        expect(context.memory.checkouts.get(changed.checkoutId)).toMatchObject({ replacesCheckoutId: checkout.id })
      })

      it('rule 4: a payment method change with the plan’s next payment due within a day is refused, so it is never charged twice', async () => {
        const context = setup()
        const checkout = context.memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-02T00:00:00.000Z', nextChargeAt: '2026-10-02T00:00:00.000Z' })
        context.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-05T00:00:00.000Z', cancelAtPeriodEnd: false })
        listed(context.client).mockResolvedValue([])
        const refused = await context.service.startCheckout({ subject, actor, interval: 'month', paymentMethodChange: true }).catch((error: unknown) => error)
        expect(refused).toBeInstanceOf(PlanChangeNotNowError)
        expect((refused as PlanChangeNotNowError).code).toBe('payment_due')
        expect(context.client.createSubscription).not.toHaveBeenCalled()
      })

      it('rule 5: the old payment lands after the new mandate was approved and the new one is charged too: the next month is credited, never the same one, and flagged for a refund review', async () => {
        const context = setup()
        const { checkout, access } = pastDue(context)
        const started = await context.service.startCheckout({ subject, actor, interval: 'month' })
        const newId = `snss_${hex(started.checkoutId)}`
        await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE')))
        expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced' })
        const paidBefore = context.memory.checkouts.get(started.checkoutId)!.paidThroughAt

        // The new mandate's first payment, then the old mandate's late retry: two months, one after the other.
        const takenAt = new Date('2026-10-03T06:00:00.000Z')
        await context.service.handleWebhook(charge(newId, 'new_p1', takenAt, 'SUCCESS', takenAt))
        const firstEnd = [...context.memory.payments.values()].find((row) => row.providerPaymentId === 'new_p1')!.periodEnd!
        expect(Date.parse(firstEnd)).toBeGreaterThan(Date.parse(paidBefore ?? NOW.toISOString()))
        await context.service.handleWebhook(charge(checkout.providerSubscriptionId, 'cf_auto_2', new Date('2026-10-03T09:00:00.000Z'), 'SUCCESS', new Date('2026-09-30T06:00:00.000Z')))
        const late = [...context.memory.payments.values()].find((row) => row.providerPaymentId === 'cf_auto_2')!
        expect(late).toMatchObject({ status: 'success', periodStart: firstEnd })
        expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ paidThroughAt: late.periodEnd })
        expect(Date.parse(context.memory.access.get(access.id)!.periodEndsAt!)).toBeGreaterThanOrEqual(Date.parse(late.periodEnd!))
        expect(context.memory.access.get(access.id)).toMatchObject({ providerSubscriptionId: newId, status: 'active' })
        expect(context.memory.audits.filter((entry) => entry.action === 'charge_on_replaced_mandate_credited')).toEqual([
          expect.objectContaining({ subjectId: checkout.id, details: expect.objectContaining({ creditedTo: started.checkoutId, periodStart: firstEnd }) }),
        ])
        expect(attention(context)).toEqual(['charge_on_replaced_mandate_credited'])
        // The same notice again changes nothing more.
        await context.service.handleWebhook(charge(checkout.providerSubscriptionId, 'cf_auto_2', new Date('2026-10-03T09:00:00.000Z'), 'SUCCESS', new Date('2026-09-30T06:00:00.000Z')))
        expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ paidThroughAt: late.periodEnd })
        expect(context.client.cancelSubscription).not.toHaveBeenCalledWith(newId)
      })
    })
  })

  describe('a plan change over a plan paid to less than ~26 hours ahead', () => {
    it('auto-renew off: the first charge is Cashfree’s earliest, never before the plan is paid to; access is never cut short', async () => {
      for (const [hoursLeft, expected] of [[20, EARLIEST], [25.5, '2026-10-02T07:30:00.000Z']] as const) {
        const context = setup()
        const paidTo = new Date(NOW.getTime() + hoursLeft * 3600_000).toISOString()
        const old = context.memory.seedCheckout({ price: monthly, subject, status: 'cancelled', paidThroughAt: paidTo, nextChargeAt: null })
        const access = context.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: old.providerSubscriptionId, periodStartedAt: null, periodEndsAt: paidTo, cancelAtPeriodEnd: true })
        const started = await context.service.startCheckout({ subject, actor, interval: 'year' })
        expect(call(context.client.createSubscription)).toMatchObject({ firstChargeAt: new Date(expected) })
        // A cancelled mandate takes nothing more: Cashfree is not asked.
        expect(listed(context.client)).not.toHaveBeenCalled()
        await context.service.handleWebhook(signed(statusWebhook(`snss_${hex(started.checkoutId)}`, 'ACTIVE')))
        const after = context.memory.access.get(access.id)!
        expect(Date.parse(after.periodEndsAt!)).toBeGreaterThanOrEqual(Date.parse(paidTo))
        expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ paidThroughAt: paidTo })
        // The yearly payment starts where the paid month ends, never earlier.
        const takenAt = new Date(expected)
        await context.service.handleWebhook(charge(`snss_${hex(started.checkoutId)}`, 'year_p1', takenAt, 'SUCCESS', takenAt, 1000))
        const paid = [...context.memory.payments.values()].find((row) => row.providerPaymentId === 'year_p1')!
        expect(Date.parse(paid.periodStart!)).toBeGreaterThanOrEqual(Date.parse(paidTo))
      }
    })

    it('still on auto-renew with its next payment due within a day: refused (no second payment), nothing set up', async () => {
      const context = setup()
      const paidTo = new Date(NOW.getTime() + 20 * 3600_000).toISOString()
      const old = context.memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: paidTo, nextChargeAt: paidTo })
      context.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: old.providerSubscriptionId, periodStartedAt: null, periodEndsAt: new Date(Date.parse(paidTo) + 3 * 86_400_000).toISOString(), cancelAtPeriodEnd: false })
      await expect(context.service.startCheckout({ subject, actor, interval: 'year' })).rejects.toMatchObject({ code: 'payment_due' })
      expect(context.client.createSubscription).not.toHaveBeenCalled()
    })

    it('still on auto-renew while its own first payment is a month away (a setup from before the fix): Cashfree’s earliest, once the old mandate is checked', async () => {
      const context = setup()
      const old = context.memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: null, nextChargeAt: '2026-10-28T06:00:00.000Z', activatedAt: '2026-09-28T06:00:00.000Z' })
      context.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: old.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-06T06:00:00.000Z', cancelAtPeriodEnd: false })
      listed(context.client).mockResolvedValue([])
      const started = await context.service.startCheckout({ subject, actor, interval: 'year' })
      expect(call(context.client.createSubscription)).toMatchObject({ firstChargeAt: new Date(EARLIEST) })
      await context.service.handleWebhook(signed(statusWebhook(`snss_${hex(started.checkoutId)}`, 'ACTIVE')))
      expect(context.memory.checkouts.get(old.id)).toMatchObject({ status: 'replaced' })
      expect(context.client.cancelSubscription).toHaveBeenCalledWith(old.providerSubscriptionId)
    })

    it('a plan paid to more than ~26 hours ahead keeps its own start date exactly as before (no new date, no Cashfree check)', async () => {
      const context = setup()
      const old = context.memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: '2026-10-20T00:00:00.000Z', nextChargeAt: '2026-10-20T00:00:00.000Z' })
      context.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: old.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-10-23T00:00:00.000Z', cancelAtPeriodEnd: false })
      const started = await context.service.startCheckout({ subject, actor, interval: 'year' })
      expect(call(context.client.createSubscription)).toMatchObject({ firstChargeAt: new Date('2026-10-20T00:00:00.000Z') })
      expect(listed(context.client)).not.toHaveBeenCalled()
      expect(await context.memory.store.firstChargeTimeSent(started.checkoutId)).toBeNull()
    })
  })
})

describe('a new auto-pay replacing a paid-up, auto-renewing plan (owner review of 31 Dec: every replacement, not only a first charge date)', () => {
  // NOW is 1 Oct 2026, 06:00Z. The old monthly plan is paid to `due`; its renewal is taken on that day.
  const actor = { id: profileId, email: 'meera@example.com' }
  const hex = (id: string) => id.replace(/-/g, '')
  const DAY = 86_400_000
  const MESSAGE = 'Your earlier payment went through, so your plan continues and you were not charged again. You can change your payment method now; the new one will start when this period ends.'
  const listed = (client: ReturnType<typeof fakeClient>) => client.listSubscriptionPayments as unknown as ReturnType<typeof vi.fn>
  const cancelled = (context: ReturnType<typeof setup>) => (context.client.cancelSubscription as unknown as ReturnType<typeof vi.fn>).mock.calls.map((args) => args[0])
  const attention = (context: ReturnType<typeof setup>) => context.log.mock.calls.filter(([event]) => event === BILLING_ATTENTION_LOG).map(([, details]) => (details as { reason: string }).reason)
  const ist = (date: Date) => new Date(date.getTime() + 5.5 * 3600_000).toISOString().replace('Z', '+05:30')
  const charge = (subscriptionId: string, paymentId: string, at: Date, rupees = 100) => signed({
    data: {
      subscription_id: subscriptionId, payment_id: paymentId, cf_payment_id: `cf_${paymentId}`, payment_type: 'CHARGE', payment_amount: rupees, payment_currency: 'INR',
      payment_status: 'SUCCESS', payment_initiated_date: ist(new Date(at.getTime() - DAY)), payment_schedule_date: ist(at),
    },
    event_time: ist(at),
    type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
  })
  const paidRow = (paymentId: string) => ({ paymentId, cfPaymentId: `cf_${paymentId}`, paymentType: 'CHARGE' as const, status: 'SUCCESS', amountMinor: 10000, currency: 'INR', scheduledFor: null, initiatedAt: null, completedAt: null, failureReason: null })

  function paidUp(context: ReturnType<typeof setup>, dueInMs: number) {
    const due = new Date(NOW.getTime() + dueInMs)
    const checkout = context.memory.seedCheckout({ price: monthly, subject, status: 'active', paidThroughAt: due.toISOString(), nextChargeAt: due.toISOString() })
    const access = context.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodStartedAt: null, periodEndsAt: new Date(due.getTime() + 3 * DAY).toISOString(), cancelAtPeriodEnd: false })
    return { checkout, access, due }
  }

  const changes = {
    'a payment method change starting on the paid-to date': { interval: 'month' as const, paymentMethodChange: true, rupees: 100 },
    'a monthly to yearly change': { interval: 'year' as const, paymentMethodChange: false, rupees: 1000 },
  }

  for (const [name, change] of Object.entries(changes)) {
    describe(name, () => {
      const start = (context: ReturnType<typeof setup>) => context.service.startCheckout({ subject, actor, interval: change.interval, ...(change.paymentMethodChange ? { paymentMethodChange: true } : {}) })

      it('is refused while the old plan’s next payment is due within 3 days (the reviewer’s A at 3 days and B at 2 days), nothing set up', async () => {
        for (const dueIn of [3 * DAY, 2 * DAY, 20 * 3600_000]) {
          const context = setup()
          paidUp(context, dueIn)
          const refused = await start(context).catch((error: unknown) => error)
          expect(refused).toBeInstanceOf(PlanChangeNotNowError)
          expect((refused as PlanChangeNotNowError).code).toBe('payment_due')
          expect(context.client.createSubscription).not.toHaveBeenCalled()
        }
      })

      it('A: the old plan renews before the new auto-pay is approved: the new one is cancelled and set aside, the old one keeps its new month and auto-renew, and the member is told', async () => {
        const context = setup()
        const { checkout, access, due } = paidUp(context, 3 * DAY + 6 * 3600_000)
        const started = await start(context)
        expect(started).toMatchObject({ startsAt: due.toISOString() })
        const newId = `snss_${hex(started.checkoutId)}`
        // Cashfree takes the old plan's renewal on its due date.
        await context.service.handleWebhook(charge(checkout.providerSubscriptionId, 'old_renewal', due))
        const renewedTo = context.memory.checkouts.get(checkout.id)!.paidThroughAt!
        expect(Date.parse(renewedTo)).toBeGreaterThan(due.getTime() + 27 * DAY)
        // Then the member approves the new auto-pay; Cashfree confirms the renewal as SUCCESS.
        listed(context.client).mockResolvedValue([paidRow('old_renewal')])
        await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE', ist(new Date(due.getTime() + 3600_000)))))

        expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'replaced', activatedAt: null, providerStatus: 'CANCELLED' })
        expect(cancelled(context)).toEqual([newId])
        expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'active', paidThroughAt: renewedTo })
        expect(context.memory.access.get(access.id)).toMatchObject({ providerSubscriptionId: checkout.providerSubscriptionId, status: 'active', cancelAtPeriodEnd: false })
        expect(Date.parse(context.memory.access.get(access.id)!.periodEndsAt!)).toBeGreaterThanOrEqual(Date.parse(renewedTo))
        expect(context.memory.audits.filter((entry) => entry.action === SET_ASIDE_FOR_EARLIER_PAYMENT)).toHaveLength(1)
        // The member's billing page says so, word for word.
        const page = buildPlanBillingView({
          plan: 'creator_pro', prices: [monthly, yearly], configured: true, now: NOW,
          billing: { access: context.memory.access.get(access.id)!, accessIsCurrent: true, checkout: context.memory.checkouts.get(checkout.id)!, pendingCheckout: context.memory.checkouts.get(started.checkoutId)!, payments: [], trial: null },
        })
        expect(page.earlierPaymentNotice).toEqual({ checkoutId: started.checkoutId, message: MESSAGE })
        expect(attention(context)).toEqual([])
        expect(context.client.raiseCharge).not.toHaveBeenCalled()
      })

      it('B: the new auto-pay is approved, the old renewal still goes through, then the new one is charged: the new payment pays the next period, never the same month, and is flagged for a refund review', async () => {
        const context = setup()
        const { checkout, access, due } = paidUp(context, 3 * DAY + 6 * 3600_000)
        const started = await start(context)
        const newId = `snss_${hex(started.checkoutId)}`
        await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE')))
        expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced' })
        expect(context.memory.access.get(access.id)).toMatchObject({ providerSubscriptionId: newId })

        // Cashfree could not stop the old renewal after its notice: it is taken on the due date.
        await context.service.handleWebhook(charge(checkout.providerSubscriptionId, 'old_renewal', due))
        const old = [...context.memory.payments.values()].find((row) => row.providerPaymentId === 'old_renewal')!
        expect(old).toMatchObject({ status: 'success', periodStart: due.toISOString() })
        expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ paidThroughAt: old.periodEnd })
        expect(attention(context)).toEqual(['charge_on_replaced_mandate_credited'])
        expect(context.memory.audits.filter((entry) => entry.action === 'charge_on_replaced_mandate_credited')).toEqual([
          expect.objectContaining({ subjectId: checkout.id, details: expect.objectContaining({ creditedTo: started.checkoutId, periodStart: due.toISOString() }) }),
        ])

        // The new auto-pay's first payment on the same day pays the period after it.
        await context.service.handleWebhook(charge(newId, 'new_first', due, change.rupees))
        const first = [...context.memory.payments.values()].find((row) => row.providerPaymentId === 'new_first')!
        expect(first).toMatchObject({ status: 'success', periodStart: old.periodEnd })
        expect(Date.parse(context.memory.access.get(access.id)!.periodEndsAt!)).toBeGreaterThanOrEqual(Date.parse(first.periodEnd!))
        expect(context.client.cancelSubscription).not.toHaveBeenCalledWith(newId)
      })

      it('a slow bank (eNACH) approval of the new auto-pay that arrives after the old renewal went through: the new one is set aside, the old one kept', async () => {
        const context = setup()
        const { checkout, access, due } = paidUp(context, 3 * DAY + 6 * 3600_000)
        const started = await start(context)
        const newId = `snss_${hex(started.checkoutId)}`
        await context.service.handleWebhook(signed(statusWebhook(newId, 'BANK_APPROVAL_PENDING')))
        expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'pending_approval' })
        await context.service.handleWebhook(charge(checkout.providerSubscriptionId, 'old_renewal', due))
        listed(context.client).mockResolvedValue([paidRow('old_renewal')])
        // The bank approves two days after the renewal.
        await context.service.handleWebhook(signed(statusWebhook(newId, 'ACTIVE', ist(new Date(due.getTime() + 2 * DAY)))))
        expect(context.memory.checkouts.get(started.checkoutId)).toMatchObject({ status: 'replaced', activatedAt: null })
        expect(cancelled(context)).toEqual([newId])
        expect(context.memory.checkouts.get(checkout.id)!.status).toBe('active')
        expect(context.memory.access.get(access.id)).toMatchObject({ providerSubscriptionId: checkout.providerSubscriptionId, cancelAtPeriodEnd: false })
      })
    })
  }

  it('a coupon checkout over the plan is left as it was: no change is set aside or credited for it', async () => {
    const context = setup()
    const { checkout } = paidUp(context, 10 * DAY)
    // A coupon setup replacing the plan (seeded: coupons are refused over a renewing plan at checkout).
    const seeded = context.memory.seedCheckout({ price: monthly, subject, status: 'created', chargeMode: 'merchant', couponAmountMinor: 8000, couponPayments: 3 })
    const coupon = { ...seeded, replacesCheckoutId: checkout.id }
    context.memory.checkouts.set(coupon.id, coupon)
    await context.service.handleWebhook(charge(checkout.providerSubscriptionId, 'old_renewal', new Date(NOW.getTime() + 10 * DAY)))
    listed(context.client).mockResolvedValue([paidRow('old_renewal')])
    await context.service.handleWebhook(signed(statusWebhook(coupon.providerSubscriptionId, 'ACTIVE', ist(new Date(NOW.getTime() + 11 * DAY)))))
    expect(context.memory.checkouts.get(coupon.id)).toMatchObject({ status: 'active', replacesCheckoutId: checkout.id })
    expect(context.memory.audits.some((entry) => entry.action === SET_ASIDE_FOR_EARLIER_PAYMENT || entry.action === EARLIER_PAYMENT_NOT_KEPT)).toBe(false)
    expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced' })
  })
})

describe('Founding Member review (owner, 1 Jan 2027): the ledger never changes a lifetime plan', () => {
  const LIFETIME_ORDER = 'pln_founding_placeholder_0001'
  const lifetime = (context: ReturnType<typeof setup>) => context.memory.seedAccess({
    subject, planCode: 'creator_pro', status: 'active', billingProvider: 'lifetime', providerSubscriptionId: LIFETIME_ORDER,
    periodStartedAt: NOW.toISOString(), periodEndsAt: null, cancelAtPeriodEnd: false,
  })
  const untouched = (context: ReturnType<typeof setup>, id: string) => expect(context.memory.access.get(id)).toMatchObject({
    billingProvider: 'lifetime', providerSubscriptionId: LIFETIME_ORDER, status: 'active', periodEndsAt: null, cancelAtPeriodEnd: false,
  })
  const closedFor = (context: ReturnType<typeof setup>, checkoutId: string) => context.memory.audits
    .filter((entry) => entry.subjectId === checkoutId && entry.action === LIFETIME_PLAN_MANDATE_CLOSED).map((entry) => entry.details?.trigger)
  const chargeWebhook = (subscriptionId: string, paymentId: string, amount = 100) => signed({
    data: {
      subscription_id: subscriptionId, payment_id: paymentId, cf_payment_id: `cf_${paymentId}`, payment_type: 'CHARGE', payment_amount: amount,
      payment_currency: 'INR', payment_status: 'SUCCESS', payment_initiated_date: '2026-10-01T12:30:00+05:30',
    },
    event_time: '2026-10-01T12:40:00+05:30',
    type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
  })

  it('(a) a monthly mandate approved after lifetime started gives no access, is closed, cancelled at Cashfree and raised', async () => {
    const context = setup()
    const row = lifetime(context)
    const checkout = context.memory.seedCheckout({ price: monthly, subject, status: 'pending_approval' })
    await context.service.handleWebhook(signed(statusWebhook(checkout.providerSubscriptionId, 'ACTIVE')))
    untouched(context, row.id)
    expect(context.memory.currentRows(subject)).toHaveLength(1)
    expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced', activatedAt: null, cancelledAt: NOW.toISOString(), providerStatus: 'CANCELLED' })
    expect(context.client.cancelSubscription).toHaveBeenCalledWith(checkout.providerSubscriptionId)
    expect(closedFor(context, checkout.id)).toEqual(['approved'])
    // Turning off auto-renew afterwards: there is nothing on auto-pay, and the lifetime plan stays exactly as it was.
    await expect(context.service.cancelAutoRenew({ subject, actorProfileId: profileId })).rejects.toBeInstanceOf(NothingToCancelError)
    await expect(context.service.cancelAutoRenew({ subject, actorProfileId: profileId, endNow: true })).rejects.toBeInstanceOf(NothingToCancelError)
    untouched(context, row.id)
  })

  it('(b) an already active mandate re-read by the daily job is closed and cancelled; the lifetime row is never relinked', async () => {
    const context = setup()
    // The mandate was approved before lifetime started (its own access was ended by the hand-over), and is still live.
    const checkout = context.memory.seedCheckout({ price: monthly, subject, status: 'active', activatedAt: '2026-09-01T06:00:00.000Z', paidThroughAt: '2026-10-20T00:00:00.000Z' })
    const row = lifetime(context)
    const summary = await context.service.runSweep()
    untouched(context, row.id)
    expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced', providerStatus: 'CANCELLED' })
    expect(closedFor(context, checkout.id)).toEqual(['reread'])
    expect(summary.failures).toBe(0)
    await expect(context.service.cancelAutoRenew({ subject, actorProfileId: profileId })).rejects.toBeInstanceOf(NothingToCancelError)
    untouched(context, row.id)
  })

  it('(c) a charge that succeeds on such a mandate extends nothing, is listed for a refund, and the mandate is closed', async () => {
    const context = setup()
    const checkout = context.memory.seedCheckout({ price: monthly, subject, status: 'active', activatedAt: '2026-09-01T06:00:00.000Z', paidThroughAt: '2026-10-01T00:00:00.000Z' })
    const row = lifetime(context)
    await context.service.handleWebhook(chargeWebhook(checkout.providerSubscriptionId, 'renewal_1'))
    untouched(context, row.id)
    expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced', paidThroughAt: '2026-10-01T00:00:00.000Z', providerStatus: 'CANCELLED' })
    const [paid] = [...context.memory.payments.values()]
    expect(paid).toMatchObject({ status: 'success', periodStart: null, periodEnd: null, amountMinor: 10000 })
    expect(context.memory.audits.filter((entry) => entry.action === CHARGE_WHILE_LIFETIME_PLAN).map((entry) => entry.details?.paymentId)).toEqual([paid!.id])
    expect(closedFor(context, checkout.id)).toEqual(['charged'])
    expect(context.log).toHaveBeenCalledWith(BILLING_ATTENTION_LOG, { reason: CHARGE_WHILE_LIFETIME_PLAN, checkoutId: checkout.id })
    // Auto-renew off afterwards: nothing to cancel, no end date put on the lifetime plan.
    await expect(context.service.cancelAutoRenew({ subject, actorProfileId: profileId })).rejects.toBeInstanceOf(NothingToCancelError)
    untouched(context, row.id)
    // A second report of the same charge changes nothing.
    await context.service.handleWebhook(chargeWebhook(checkout.providerSubscriptionId, 'renewal_1'))
    expect(context.memory.payments.size).toBe(1)
    untouched(context, row.id)
  })

  it('retries a failed cancel every hour, raising each failure, until Cashfree cancels it', async () => {
    const cancelSubscription = vi.fn(async (): Promise<null> => { throw new PaymentProviderError('provider_unreachable') })
    const client = fakeClient({ cancelSubscription: cancelSubscription as never })
    const context = setup({ client })
    const row = lifetime(context)
    const checkout = context.memory.seedCheckout({ price: monthly, subject, status: 'pending_approval' })
    await context.service.handleWebhook(signed(statusWebhook(checkout.providerSubscriptionId, 'ACTIVE')))
    const failures = () => context.memory.audits.filter((entry) => entry.subjectId === checkout.id && entry.action === LIFETIME_PLAN_MANDATE_CANCEL_FAILED).length
    expect(failures()).toBe(1)
    expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced', providerStatus: 'ACTIVE' })
    await context.service.runSweep()
    expect(failures()).toBe(2)
    cancelSubscription.mockImplementation(async () => null)
    await context.service.runSweep()
    expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced', providerStatus: 'CANCELLED' })
    expect(failures()).toBe(2)
    untouched(context, row.id)
  })

  it('a refused cancel of a setup Cashfree already ended is recorded, not raised', async () => {
    const client = fakeClient({
      cancelSubscription: vi.fn(async () => { throw new CashfreeSubscriptionsError(400, 'subscription cannot be cancelled', 'request_failed', 'invalid_request_error') }) as never,
      getSubscription: vi.fn(async (id: string) => ({ subscriptionId: id, cfSubscriptionId: 'cf1', sessionId: null, status: 'LINK_EXPIRED', nextScheduleDate: null, firstChargeTime: null, paymentMethod: null, authorizationStatus: 'FAILED' })) as never,
    })
    const context = setup({ client })
    lifetime(context)
    const stale = context.memory.seedCheckout({ price: monthly, subject, status: 'created' })
    await context.service.closeMandatesForLifetimePlan(subject)
    expect(context.memory.checkouts.get(stale.id)).toMatchObject({ status: 'replaced', providerStatus: 'LINK_EXPIRED' })
    expect(context.memory.audits.some((entry) => entry.action === LIFETIME_PLAN_MANDATE_CANCEL_FAILED)).toBe(false)
  })

  it('when lifetime starts, closes EVERY open mandate of the member: old pending approvals, lapsed waiting access, on hold, paused', async () => {
    const context = setup()
    const other = { kind: 'profile' as const, profileId: '77777777-7777-4777-8777-777777777777' }
    const oldPending = context.memory.seedCheckout({ price: monthly, subject, status: 'pending_approval' })
    context.memory.checkouts.set(oldPending.id, { ...oldPending, createdAt: new Date(NOW.getTime() - 9 * 86_400_000).toISOString() })
    const lapsed = context.memory.seedCheckout({ price: yearly, subject, status: 'active', activatedAt: '2026-08-01T06:00:00.000Z', paidThroughAt: '2026-09-01T00:00:00.000Z' })
    context.memory.seedAccess({ subject, planCode: 'creator_pro', status: 'expired', billingProvider: 'cashfree', providerSubscriptionId: lapsed.providerSubscriptionId, periodStartedAt: null, periodEndsAt: '2026-09-04T00:00:00.000Z', cancelAtPeriodEnd: false })
    const onHold = context.memory.seedCheckout({ price: monthly, subject, status: 'on_hold', activatedAt: '2026-08-01T06:00:00.000Z' })
    const paused = context.memory.seedCheckout({ price: monthly, subject, status: 'paused', activatedAt: '2026-08-01T06:00:00.000Z' })
    const created = context.memory.seedCheckout({ price: monthly, subject, status: 'created' })
    const failed = context.memory.seedCheckout({ price: monthly, subject, status: 'failed' })
    const someoneElse = context.memory.seedCheckout({ price: monthly, subject: other, status: 'active', activatedAt: '2026-08-01T06:00:00.000Z' })

    // Without a current lifetime plan nothing is touched.
    await expect(context.service.closeMandatesForLifetimePlan(subject)).resolves.toBe(0)
    expect(context.memory.checkouts.get(onHold.id)!.status).toBe('on_hold')

    const row = lifetime(context)
    await expect(context.service.closeMandatesForLifetimePlan(subject)).resolves.toBe(5)
    for (const checkout of [oldPending, lapsed, onHold, paused, created]) {
      expect(context.memory.checkouts.get(checkout.id)).toMatchObject({ status: 'replaced', providerStatus: 'CANCELLED' })
      expect(closedFor(context, checkout.id)).toEqual(['lifetime_started'])
      expect(context.client.cancelSubscription).toHaveBeenCalledWith(checkout.providerSubscriptionId)
    }
    expect(context.memory.checkouts.get(failed.id)!.status).toBe('failed')
    expect(context.memory.checkouts.get(someoneElse.id)!.status).toBe('active')
    untouched(context, row.id)
    // Nothing is left open: a second run finds nothing.
    await expect(context.service.closeMandatesForLifetimePlan(subject)).resolves.toBe(0)
  })

  it('the hourly billing job closes a mandate left open when lifetime started (the close after the grant failed)', async () => {
    const context = setup()
    const row = lifetime(context)
    // Older than 7 days: the job's usual re-read skips it, the lifetime step does not.
    const pending = context.memory.seedCheckout({ price: monthly, subject, status: 'pending_approval' })
    context.memory.checkouts.set(pending.id, { ...pending, createdAt: new Date(NOW.getTime() - 30 * 86_400_000).toISOString(), lastCheckedAt: NOW.toISOString() })
    context.repository.listCheckoutsToReconcile.mockImplementation(async () => [])
    const summary = await context.service.runSweep()
    expect(summary.lifetimeMandatesClosed).toBe(1)
    expect(context.memory.checkouts.get(pending.id)).toMatchObject({ status: 'replaced', providerStatus: 'CANCELLED' })
    untouched(context, row.id)
  })

  it('after a Founding Member refund the lifetime plan ends and no closed mandate comes back', async () => {
    const context = setup()
    const row = lifetime(context)
    const checkout = context.memory.seedCheckout({ price: monthly, subject, status: 'active', activatedAt: '2026-09-01T06:00:00.000Z', paidThroughAt: '2026-10-20T00:00:00.000Z' })
    await context.service.closeMandatesForLifetimePlan(subject)
    // The refund is confirmed: the Founding Member repository ends the lifetime row (revokeAccessLocked).
    context.memory.access.set(row.id, { ...context.memory.access.get(row.id)!, status: 'cancelled', periodEndsAt: NOW.toISOString(), cancelAtPeriodEnd: true })
    // Cashfree still reports the old mandate active, and it even takes a payment.
    await context.service.handleWebhook(signed(statusWebhook(checkout.providerSubscriptionId, 'ACTIVE', '2026-10-01T12:00:00+05:30')))
    await context.service.handleWebhook(chargeWebhook(checkout.providerSubscriptionId, 'late_renewal'))
    await context.service.runSweep()
    expect(context.memory.checkouts.get(checkout.id)!.status).toBe('replaced')
    expect(context.memory.currentRows(subject)).toHaveLength(0)
    expect(context.memory.access.get(row.id)).toMatchObject({ billingProvider: 'lifetime', status: 'cancelled' })
    expect(context.memory.audits.some((entry) => entry.subjectId === checkout.id && entry.action === 'charge_on_replaced_mandate')).toBe(true)
    await expect(context.service.cancelAutoRenew({ subject, actorProfileId: profileId })).rejects.toBeInstanceOf(NothingToCancelError)
  })

  it('refuses a new Creator Pro checkout while a Founding Member payment is open or paid', async () => {
    for (const state of ['open', 'paid'] as const) {
      const context = setup({ foundingMemberOrder: state })
      await expect(startMonthly(context.service)).rejects.toEqual(new FoundingMemberOrderOpenError(state))
      expect(context.client.createSubscription).not.toHaveBeenCalled()
      expect(context.memory.checkouts.size).toBe(0)
    }
    const none = setup({ foundingMemberOrder: null })
    await expect(startMonthly(none.service)).resolves.toMatchObject({ mode: 'sandbox' })
  })

  it('the hourly billing job finishes paid Founding Member orders still waiting, and a failure does not stop the job', async () => {
    const finish = vi.fn(async () => ({ checked: 2, started: 1 }))
    const context = setup({ finishFoundingMemberOrders: finish })
    await expect(context.service.runSweep()).resolves.toMatchObject({ foundingOrdersChecked: 2, foundingOrdersStarted: 1, failures: 0 })
    expect(finish).toHaveBeenCalledTimes(1)
    finish.mockRejectedValueOnce(new Error('database unavailable'))
    const summary = await context.service.runSweep()
    expect(summary).toMatchObject({ foundingOrdersChecked: 0, failures: 1 })
    expect(context.log).toHaveBeenCalledWith('billing_founding_orders_failed', { message: 'database unavailable' })
    // Without Cashfree set up the waiting orders are still tried.
    const off = setup({ configured: false, finishFoundingMemberOrders: finish })
    await off.service.runSweep()
    expect(finish).toHaveBeenCalledTimes(3)
  })
})
