import { describe, expect, it, vi } from 'vitest'
import { CASHFREE_API_VERSION } from '@/features/payments/cashfree'
import { cashfreeOnDemandPlanIdFor, cashfreePlanIdFor, chargeAttemptFromPaymentId, chargeCycleFromPaymentId, chargePaymentIdFor, chargeRetryPaymentIdFor } from './billing-config'
import { PaymentProviderError } from '@/features/payments/types'
import { plainPurchaseFirstChargeAt } from './plans'
import {
  CashfreeSubscriptionsError,
  cashfreeIdempotencyKey,
  cashfreePaymentRemarks,
  createCashfreeSubscriptionsClient,
  isSubscriptionsNotEnabledError,
  mapCashfreeSubscription,
  mapCashfreeSubscriptionPayment,
  normalizePaymentMethod,
  logBillingEvent,
  PAYMENT_PROVIDER_ISSUE_TAG,
} from './cashfree-subscriptions'

const config = { clientId: 'TEST10123456789', clientSecret: 'cfsk_ma_test_secret', environment: 'sandbox' as const, international: false }
const subscriptionId = 'snss_0f7e5b1c111141118111111111111111'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function subscriptionEntity(overrides: Record<string, unknown> = {}) {
  return {
    cf_subscription_id: '5012345',
    subscription_id: subscriptionId,
    subscription_session_id: 'sub_session_abc',
    subscription_status: 'INITIALIZED',
    next_schedule_date: null,
    ...overrides,
  }
}

function call(fetchMock: ReturnType<typeof vi.fn>, index = 0) {
  const [url, init] = fetchMock.mock.calls[index] as unknown as [string, RequestInit]
  return { url, init, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null }
}

describe('Cashfree subscriptions client', () => {
  it('creates a PERIODIC plan with the exact rupee amount, pinned version and idempotency key', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ plan_id: 'snsp_1', plan_status: 'ACTIVE' }))
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    await expect(client.createPlan({ planId: 'snsp_22222222222242228222222222222222', name: 'Creator Pro yearly', amountMinor: 100000, interval: 'year' }))
      .resolves.toEqual({ planId: 'snsp_22222222222242228222222222222222' })
    const { url, init, headers, body } = call(fetchMock)
    expect(url).toBe('https://sandbox.cashfree.com/pg/plans')
    expect(init.method).toBe('POST')
    expect(headers['x-api-version']).toBe(CASHFREE_API_VERSION)
    expect(headers['x-client-id']).toBe(config.clientId)
    expect(headers['x-client-secret']).toBe(config.clientSecret)
    expect(headers['x-idempotency-key']).toBe('snsp_22222222222242228222222222222222')
    expect(body).toEqual({
      plan_id: 'snsp_22222222222242228222222222222222',
      plan_name: 'Creator Pro yearly',
      plan_type: 'PERIODIC',
      plan_currency: 'INR',
      plan_recurring_amount: 1000,
      plan_max_amount: 1000,
      plan_intervals: 1,
      plan_interval_type: 'YEAR',
    })
    expect(url).not.toContain(config.clientSecret)
  })

  it('Plan coupons Part B: creates the ON_DEMAND plan with only a ceiling (the full price), separate from the PERIODIC one', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ plan_id: 'snsd_1', plan_status: 'ACTIVE' }))
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    const planId = `snsd_${cashfreePlanIdFor('22222222-2222-4222-8222-222222222222').slice(5)}`
    expect(cashfreeOnDemandPlanIdFor('22222222-2222-4222-8222-222222222222')).toBe(planId)
    await client.createPlan({ planId, name: 'Creator Pro yearly offer', amountMinor: 99900, interval: 'year', note: 'Sea N Shore Creator Pro with a coupon', planType: 'ON_DEMAND' })
    const { headers, body } = call(fetchMock)
    expect(headers['x-idempotency-key']).toBe(planId)
    expect(body).toEqual({
      plan_id: planId, plan_name: 'Creator Pro yearly offer', plan_type: 'ON_DEMAND', plan_currency: 'INR', plan_max_amount: 999, plan_note: 'Sea N Shore Creator Pro with a coupon',
    })
  })

  it('Plan coupons Part B: sets up an ON_DEMAND mandate with only the refundable ₹1 authorization and nothing scheduled', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(subscriptionEntity()))
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    await client.createSubscription({
      subscriptionId, planId: 'snsd_22222222222242228222222222222222', customer: { name: 'Member', email: 'a@b.co', phoneE164: '+919876543210' },
      returnUrl: null, firstChargeAt: new Date('2027-01-01T06:00:00.000Z'), paymentMethods: ['upi'], note: 'Creator Pro', tags: {}, authorizationOnly: true,
    })
    const { body } = call(fetchMock)
    expect(body.authorization_details).toEqual({ payment_methods: ['upi'], authorization_amount: 1, authorization_amount_refund: true })
    expect(body).not.toHaveProperty('subscription_first_charge_time')
  })

  it('treats an existing plan id as success (a retry of a create that reached Cashfree)', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ message: 'plan_id already exists' }, 409))
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    await expect(client.createPlan({ planId: 'snsp_x', name: 'Creator Pro monthly', amountMinor: 10050, interval: 'month' })).resolves.toEqual({ planId: 'snsp_x' })
    expect(call(fetchMock).body.plan_recurring_amount).toBe(100.5)
  })

  it('creates a subscription for an existing plan with the customer, return URL and scheduled start', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(subscriptionEntity()))
    const client = createCashfreeSubscriptionsClient({ ...config, environment: 'production' }, fetchMock)
    const created = await client.createSubscription({
      subscriptionId,
      planId: 'snsp_22222222222242228222222222222222',
      customer: { name: 'Capt. Meera Rao', email: 'meera@example.com', phoneE164: '+919876543210' },
      returnUrl: 'https://seanshore.example/api/billing/cashfree/return?checkout=0f7e5b1c-1111-4111-8111-111111111111',
      firstChargeAt: new Date('2026-11-01T06:00:00.456Z'),
      paymentMethods: ['upi', 'card', 'enach'],
      note: 'Creator Pro (yearly)',
      tags: { sns_checkout_id: '0f7e5b1c-1111-4111-8111-111111111111', empty: '' },
    })
    expect(created).toMatchObject({ subscriptionId, sessionId: 'sub_session_abc', status: 'INITIALIZED', cfSubscriptionId: '5012345' })
    const { url, headers, body } = call(fetchMock)
    expect(url).toBe('https://api.cashfree.com/pg/subscriptions')
    expect(headers['x-idempotency-key']).toBe(subscriptionId)
    expect(body).toEqual({
      subscription_id: subscriptionId,
      customer_details: { customer_name: 'Capt. Meera Rao', customer_email: 'meera@example.com', customer_phone: '9876543210' },
      plan_details: { plan_id: 'snsp_22222222222242228222222222222222' },
      // A scheduled first charge: only the ₹1 authorisation, refunded by Cashfree.
      authorization_details: { payment_methods: ['upi', 'card', 'enach'], authorization_amount: 1, authorization_amount_refund: true },
      subscription_meta: {
        return_url: 'https://seanshore.example/api/billing/cashfree/return?checkout=0f7e5b1c-1111-4111-8111-111111111111',
        notification_channel: ['EMAIL', 'SMS'],
      },
      subscription_first_charge_time: '2026-11-01T06:00:00Z',
      subscription_note: 'Creator Pro (yearly)',
      subscription_tags: { sns_checkout_id: '0f7e5b1c-1111-4111-8111-111111111111' },
    })
  })

  it('owner 31 Dec: a plain purchase sends its first charge date (T+1 IST) with the refundable ₹1 authorization', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(subscriptionEntity()))
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    const firstChargeAt = plainPurchaseFirstChargeAt(new Date('2027-01-05T06:00:00.000Z'))
    await client.createSubscription({
      subscriptionId, planId: 'snsp_22222222222242228222222222222222', customer: { name: 'Test Member', email: 'member@example.com', phoneE164: '+919876543210' },
      returnUrl: null, firstChargeAt, paymentMethods: ['upi', 'card', 'enach'], note: 'Creator Pro (yearly)', tags: {},
    })
    const body = call(fetchMock).body
    expect(body.subscription_first_charge_time).toBe('2027-01-06T06:15:00Z')
    expect(body.authorization_details).toEqual({ payment_methods: ['upi', 'card', 'enach'], authorization_amount: 1, authorization_amount_refund: true })
  })

  it('reuses the subscription when a retried create hits "already exists"', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ message: 'subscription already exists' }, 409))
      .mockResolvedValueOnce(jsonResponse(subscriptionEntity({ subscription_status: 'ACTIVE' })))
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    const created = await client.createSubscription({
      subscriptionId, planId: 'snsp_1', customer: { name: 'Member', email: 'a@b.co', phoneE164: '+447700900123' },
      returnUrl: null, firstChargeAt: null, paymentMethods: ['upi'], note: 'Creator Pro', tags: {},
    })
    expect(created.status).toBe('ACTIVE')
    expect(call(fetchMock).body.customer_details.customer_phone).toBe('+447700900123')
    expect(call(fetchMock).body.subscription_first_charge_time).toBeUndefined()
    expect(call(fetchMock, 1).url).toBe(`https://sandbox.cashfree.com/pg/subscriptions/${subscriptionId}`)
  })

  it('reads a subscription and its payment method', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(subscriptionEntity({
      subscription_status: 'ACTIVE',
      next_schedule_date: '2026-10-03T10:00:00+05:30',
      authorisation_details: { authorization_status: 'ACTIVE', payment_method: { upi: { upi_id: 'x@okaxis' } } },
    })))
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    await expect(client.getSubscription(subscriptionId)).resolves.toMatchObject({
      status: 'ACTIVE', nextScheduleDate: '2026-10-03T10:00:00+05:30', paymentMethod: 'upi', authorizationStatus: 'ACTIVE',
    })
    expect(call(fetchMock).init.method).toBe('GET')
  })

  it('cancels through manage and accepts an already-cancelled mandate', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(subscriptionEntity({ subscription_status: 'CANCELLED' })))
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    await expect(client.cancelSubscription(subscriptionId)).resolves.toMatchObject({ status: 'CANCELLED' })
    const { url, body } = call(fetchMock)
    expect(url).toBe(`https://sandbox.cashfree.com/pg/subscriptions/${subscriptionId}/manage`)
    expect(body).toEqual({ subscription_id: subscriptionId, action: 'CANCEL' })

    const again = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ message: 'Subscription is already cancelled' }, 400))
      .mockResolvedValueOnce(jsonResponse(subscriptionEntity({ subscription_status: 'CUSTOMER_CANCELLED' })))
    await expect(createCashfreeSubscriptionsClient(config, again).cancelSubscription(subscriptionId)).resolves.toMatchObject({ status: 'CUSTOMER_CANCELLED' })
  })

  it('owner 13 Dec: cancels one pending payment through "Manage a Single Payment", with the mandate call’s headers', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ payment_id: 'snsc_p1', cf_payment_id: '77001', payment_status: 'cancelled' }))
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    await expect(client.cancelSubscriptionPayment(subscriptionId, 'snsc_p1')).resolves.toEqual({ outcome: 'cancelled', status: 'CANCELLED', httpStatus: null, cashfreeCode: null })
    const { url, init, headers, body } = call(fetchMock)
    expect(url).toBe(`https://sandbox.cashfree.com/pg/subscriptions/${subscriptionId}/payments/snsc_p1/manage`)
    expect(init.method).toBe('POST')
    expect(body).toEqual({ subscription_id: subscriptionId, payment_id: 'snsc_p1', action: 'CANCEL' })
    expect(headers).toMatchObject({
      'x-api-version': CASHFREE_API_VERSION, 'x-client-id': config.clientId, 'x-client-secret': config.clientSecret, 'Content-Type': 'application/json', Accept: 'application/json',
    })
    // The same headers as the mandate's own manage call.
    const mandate = vi.fn(async () => jsonResponse(subscriptionEntity({ subscription_status: 'CANCELLED' })))
    await createCashfreeSubscriptionsClient(config, mandate).cancelSubscription(subscriptionId)
    expect(call(mandate).headers).toEqual(headers)
  })

  it('owner 13 Dec: never throws when a payment cannot be cancelled; a 4xx is "refused", anything else "failed"', async () => {
    const log = vi.fn()
    const processed = vi.fn(async () => jsonResponse({ message: 'Payment is already processed and cannot be cancelled', code: 'payment_not_cancellable', type: 'invalid_request_error' }, 400))
    await expect(createCashfreeSubscriptionsClient(config, processed, { log }).cancelSubscriptionPayment(subscriptionId, '77001'))
      .resolves.toEqual({ outcome: 'refused', status: null, httpStatus: 400, cashfreeCode: 'payment_not_cancellable' })
    // The logged endpoint hides both ids.
    expect(log).toHaveBeenCalledWith('cashfree_subscriptions_request_failed', expect.objectContaining({ endpoint: '/subscriptions/:id/payments/:paymentId/manage', httpStatus: 400 }))
    expect(JSON.stringify(log.mock.calls)).not.toContain('77001')
    const notFound = vi.fn(async () => jsonResponse({ message: 'not found' }, 404))
    await expect(createCashfreeSubscriptionsClient(config, notFound, { log }).cancelSubscriptionPayment(subscriptionId, 'p1')).resolves.toMatchObject({ outcome: 'refused', httpStatus: 404 })
    const broken = vi.fn(async () => jsonResponse({ message: 'server error' }, 500))
    await expect(createCashfreeSubscriptionsClient(config, broken, { log }).cancelSubscriptionPayment(subscriptionId, 'p1')).resolves.toMatchObject({ outcome: 'failed', httpStatus: 500 })
    const down = vi.fn(async () => { throw new Error('ECONNRESET') })
    await expect(createCashfreeSubscriptionsClient(config, down, { log }).cancelSubscriptionPayment(subscriptionId, 'p1'))
      .resolves.toEqual({ outcome: 'failed', status: null, httpStatus: null, cashfreeCode: 'provider_unreachable' })
    // Ids outside Cashfree's alphabet are never sent.
    const never = vi.fn()
    await expect(createCashfreeSubscriptionsClient(config, never).cancelSubscriptionPayment(subscriptionId, '../x')).resolves.toMatchObject({ outcome: 'failed', cashfreeCode: 'id_invalid' })
    await expect(createCashfreeSubscriptionsClient(config, never).cancelSubscriptionPayment('../orders', 'p1')).resolves.toMatchObject({ outcome: 'failed', cashfreeCode: 'id_invalid' })
    expect(never).not.toHaveBeenCalled()
  })

  it('raises a charge with our payment id and exact amount', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ cf_payment_id: '77001', payment_status: 'PENDING' }))
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    await expect(client.raiseCharge({ subscriptionId, paymentId: 'sc0f7e5b1c1111411181111111111111112', amountMinor: 200000, scheduleAt: new Date('2026-11-01T06:00:00Z'), remarks: 'Organization Pro renewal' }))
      .resolves.toEqual({ cfPaymentId: '77001', status: 'PENDING' })
    const { url, headers, body } = call(fetchMock)
    expect(url).toBe('https://sandbox.cashfree.com/pg/subscriptions/pay')
    expect(headers['x-idempotency-key']).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(body).toEqual({
      subscription_id: subscriptionId, payment_id: 'sc0f7e5b1c1111411181111111111111112', payment_type: 'CHARGE', payment_amount: 2000,
      payment_schedule_date: '2026-11-01T06:00:00Z', payment_remarks: 'OrganizationProRenewal',
    })
  })

  it('Round 2 live test (5-6 Dec): sends a payment note of letters and digits only, no spaces', async () => {
    expect(cashfreePaymentRemarks('Creator Pro payment 1 (coupon)')).toBe('CreatorProPayment1Coupon')
    expect(cashfreePaymentRemarks('Creator Pro payment 1 coupon')).toBe('CreatorProPayment1Coupon')
    expect(cashfreePaymentRemarks('  Creator–Pro: payment #2 (coupon) retry! ')).toBe('CreatorProPayment2CouponRetry')
    expect(cashfreePaymentRemarks('Organization Pro renewal retry')).toBe('OrganizationProRenewalRetry')
    expect(cashfreePaymentRemarks('Creator Pro payment 12 coupon')).toMatch(/^[A-Za-z0-9]+$/)
    expect(cashfreePaymentRemarks('(—)')).toBe('')
    expect(cashfreePaymentRemarks('a'.repeat(150))).toHaveLength(100)
    const fetchMock = vi.fn(async () => jsonResponse({ cf_payment_id: '77001', payment_status: 'PENDING' }))
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    await client.raiseCharge({ subscriptionId, paymentId: 'sc0f7e5b1c1111411181111111111111111', amountMinor: 500, scheduleAt: new Date('2026-12-06T08:20:00Z'), remarks: 'Creator Pro payment 1 (coupon)' })
    expect(call(fetchMock).body.payment_remarks).toBe('CreatorProPayment1Coupon')
    await client.raiseCharge({ subscriptionId, paymentId: 'sc0f7e5b1c1111411181111111111111111', amountMinor: 500, scheduleAt: new Date('2026-12-06T08:20:00Z'), remarks: '()' })
    expect(call(fetchMock, 1).body).not.toHaveProperty('payment_remarks')
  })

  it('Round 2 live test (6 Dec): the idempotency key follows the exact request, so a re-raise with a new date is a new request', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ cf_payment_id: '77001', payment_status: 'PENDING' }))
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    const input = { subscriptionId, paymentId: 'sc0f7e5b1c1111411181111111111111111', amountMinor: 500, scheduleAt: new Date('2026-12-06T08:20:00Z'), remarks: 'Creator Pro payment 1 coupon' }
    await client.raiseCharge(input)
    await client.raiseCharge(input)
    await client.raiseCharge({ ...input, scheduleAt: new Date('2026-12-07T09:22:00Z') })
    await client.raiseCharge({ ...input, paymentId: 'sc0f7e5b1c1111411181111111111111111r' })
    const keys = [0, 1, 2, 3].map((index) => call(fetchMock, index).headers['x-idempotency-key'])
    expect(keys[1]).toBe(keys[0])
    expect(new Set(keys).size).toBe(3)
    expect(keys[0]).toBe(cashfreeIdempotencyKey(input.paymentId, call(fetchMock).body))
    expect(keys.join(' ')).not.toContain(input.paymentId)
  })

  it('treats a missing payments list endpoint as "not available" and surfaces other failures', async () => {
    const missing = vi.fn(async () => jsonResponse({ message: 'not found' }, 404))
    await expect(createCashfreeSubscriptionsClient(config, missing).listSubscriptionPayments(subscriptionId)).resolves.toBeNull()
    const listed = vi.fn(async () => jsonResponse([{ cf_payment_id: '1', payment_id: 'p1', payment_status: 'SUCCESS', payment_amount: 100, payment_type: 'CHARGE' }]))
    await expect(createCashfreeSubscriptionsClient(config, listed).listSubscriptionPayments(subscriptionId)).resolves.toEqual([
      expect.objectContaining({ cfPaymentId: '1', paymentId: 'p1', status: 'SUCCESS', amountMinor: 10000, paymentType: 'CHARGE' }),
    ])
    const broken = vi.fn(async () => jsonResponse({ message: 'server error' }, 500))
    await expect(createCashfreeSubscriptionsClient(config, broken).listSubscriptionPayments(subscriptionId)).rejects.toBeInstanceOf(PaymentProviderError)
  })

  it('reports an unreachable Cashfree without leaking details', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('ECONNRESET') })
    await expect(createCashfreeSubscriptionsClient(config, fetchMock).getSubscription(subscriptionId)).rejects.toMatchObject({ code: 'provider_unreachable' })
  })

  it('refuses ids outside Cashfree alphabets before calling out', async () => {
    const fetchMock = vi.fn()
    const client = createCashfreeSubscriptionsClient(config, fetchMock)
    await expect(client.getSubscription('../orders')).rejects.toBeInstanceOf(PaymentProviderError)
    await expect(client.createPlan({ planId: 'bad id!', name: 'x', amountMinor: 100, interval: 'month' })).rejects.toBeInstanceOf(PaymentProviderError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('Cashfree subscriptions errors', () => {
  it('logs the HTTP status and Cashfree error code, type and message without any secret', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ message: 'Profile is inactive', code: 'request_failed', type: 'invalid_request_error' }, 400))
    const log = vi.fn()
    const client = createCashfreeSubscriptionsClient(config, fetchMock, { log })
    const failure = client.createPlan({ planId: 'snsp_org', name: 'Organization Pro monthly', amountMinor: 200000, interval: 'month' })
    await expect(failure).rejects.toBeInstanceOf(CashfreeSubscriptionsError)
    await expect(failure).rejects.toMatchObject({ code: 'provider_request_failed', status: 400, providerCode: 'request_failed', providerMessage: 'Profile is inactive' })
    expect(log).toHaveBeenCalledWith('cashfree_subscriptions_request_failed', {
      method: 'POST',
      endpoint: '/plans',
      environment: 'sandbox',
      error: 'provider_request_failed',
      httpStatus: 400,
      cashfreeCode: 'request_failed',
      cashfreeType: 'invalid_request_error',
      cashfreeMessage: 'Profile is inactive',
    })
    const logged = JSON.stringify(log.mock.calls)
    expect(logged).not.toContain(config.clientSecret)
    expect(logged).not.toContain(config.clientId)
  })

  it('hides subscription ids from the logged endpoint', async () => {
    const log = vi.fn()
    const client = createCashfreeSubscriptionsClient(config, vi.fn(async () => jsonResponse({ message: 'boom' }, 500)), { log })
    await expect(client.getSubscription(subscriptionId)).rejects.toBeInstanceOf(PaymentProviderError)
    expect(log.mock.calls[0]![1]).toMatchObject({ endpoint: '/subscriptions/:id', httpStatus: 500, cashfreeMessage: 'boom' })
  })

  it('recognises "Subscriptions not enabled" answers and nothing else', () => {
    expect(isSubscriptionsNotEnabledError(new CashfreeSubscriptionsError(400, 'Profile is inactive', null, null))).toBe(true)
    expect(isSubscriptionsNotEnabledError(new CashfreeSubscriptionsError(403, 'Subscription product is not activated for this merchant', null, null))).toBe(true)
    expect(isSubscriptionsNotEnabledError(new CashfreeSubscriptionsError(400, null, 'feature_not_enabled', null))).toBe(true)
    expect(isSubscriptionsNotEnabledError(new PaymentProviderError('provider_request_failed', 400, 'Subscriptions is not enabled'))).toBe(true)
    expect(isSubscriptionsNotEnabledError(new CashfreeSubscriptionsError(400, 'customer_phone is invalid', 'customer_phone_invalid', null))).toBe(false)
    expect(isSubscriptionsNotEnabledError(new CashfreeSubscriptionsError(401, 'authentication Failed', 'request_failed', null))).toBe(false)
    expect(isSubscriptionsNotEnabledError(new PaymentProviderError('provider_unreachable'))).toBe(false)
    expect(isSubscriptionsNotEnabledError(new Error('Profile is inactive'))).toBe(false)
  })
})

describe('Cashfree subscription mapping', () => {
  it('reads webhook-wrapped and flat subscription entities', () => {
    expect(mapCashfreeSubscription({ subscription_details: { subscription_id: 's1', subscription_status: 'ON_HOLD' } })).toMatchObject({ subscriptionId: 's1', status: 'ON_HOLD' })
    expect(() => mapCashfreeSubscription({})).toThrow(PaymentProviderError)
  })

  it('maps payments and payment methods', () => {
    expect(mapCashfreeSubscriptionPayment({ cf_payment_id: 9, payment_status: 'failed', payment_amount: '100.50', payment_type: 'CHARGE', failure_details: { failure_reason: 'Insufficient funds' } }))
      .toMatchObject({ cfPaymentId: '9', status: 'FAILED', amountMinor: 10050, failureReason: 'Insufficient funds' })
    expect(mapCashfreeSubscriptionPayment({ payment_status: 'SUCCESS' })).toBeNull()
    // Owner (16 Dec): the request date and, when Cashfree sends it, the completion time, kept apart.
    expect(mapCashfreeSubscriptionPayment({ cf_payment_id: 10, payment_status: 'SUCCESS', payment_initiated_date: '2026-10-08T06:00:00+05:30', payment_schedule_date: '2026-10-10T06:00:00+05:30' }))
      .toMatchObject({ initiatedAt: '2026-10-08T06:00:00+05:30', scheduledFor: '2026-10-10T06:00:00+05:30', completedAt: null })
    expect(mapCashfreeSubscriptionPayment({ cf_payment_id: 11, payment_status: 'SUCCESS', payment_initiated_date: '2026-10-08T06:00:00+05:30', payment_completion_time: '2026-10-10T10:15:00+05:30' }))
      .toMatchObject({ initiatedAt: '2026-10-08T06:00:00+05:30', completedAt: '2026-10-10T10:15:00+05:30' })
    expect(normalizePaymentMethod('UPI_AUTOPAY')).toBe('upi')
    expect(normalizePaymentMethod({ enach: {} })).toBe('enach')
    expect(normalizePaymentMethod('card')).toBe('card')
    expect(normalizePaymentMethod(null)).toBeNull()
  })
})

describe('billing event logging', () => {
  it('logs a 4xx Cashfree refusal as one tagged warning line, not a runtime error', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      logBillingEvent('billing_plan_create_failed', {
        httpStatus: 400,
        cashfreeType: 'invalid_request_error',
        cashfreeMessage: 'Profile is inactive',
      })
      expect(error).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledTimes(1)
      const [tag, line] = warn.mock.calls[0] as [string, string]
      expect(tag).toBe(PAYMENT_PROVIDER_ISSUE_TAG)
      expect(line).not.toContain('\n')
      expect(JSON.parse(line)).toEqual({
        event: 'billing_plan_create_failed',
        httpStatus: 400,
        cashfreeType: 'invalid_request_error',
        cashfreeMessage: 'Profile is inactive',
      })
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })

  it('keeps network failures and 5xx answers as errors', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      logBillingEvent('cashfree_subscriptions_request_failed', { httpStatus: 502 })
      logBillingEvent('cashfree_subscriptions_unreachable', { reason: 'TimeoutError' })
      expect(warn).not.toHaveBeenCalled()
      expect(error).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })
})

describe('charge payment ids (Plan coupons Part B reads the payment number back)', () => {
  it('reads the renewal number from our own payment id for that checkout only', () => {
    const checkoutId = '0f7e5b1c-1111-4111-8111-111111111111'
    for (const cycle of [1, 2, 12, 999999]) expect(chargeCycleFromPaymentId(checkoutId, chargePaymentIdFor(checkoutId, cycle))).toBe(cycle)
    expect(chargeCycleFromPaymentId('0f7e5b1c-1111-4111-8111-222222222222', chargePaymentIdFor(checkoutId, 3))).toBeNull()
    for (const other of [null, '', 'cfpay_1', `sc${checkoutId.replace(/-/g, '')}`, `sc${checkoutId.replace(/-/g, '')}0`, `sc${checkoutId.replace(/-/g, '')}1x`]) {
      expect(chargeCycleFromPaymentId(checkoutId, other)).toBeNull()
    }
  })

  it('gives the one retry of a payment its own id within Cashfree’s 40 characters (owner 2 Dec)', () => {
    const checkoutId = '0f7e5b1c-1111-4111-8111-111111111111'
    const hex = checkoutId.replace(/-/g, '')
    expect(chargeRetryPaymentIdFor(checkoutId, 2)).toBe(`sc${hex}2r`)
    expect(chargeRetryPaymentIdFor(checkoutId, 99999)).toHaveLength(40)
    expect(chargeRetryPaymentIdFor(checkoutId, 99999)).toMatch(/^[A-Za-z0-9_-]{3,40}$/)
    expect(() => chargeRetryPaymentIdFor(checkoutId, 100000)).toThrow('cycle_invalid')
    expect(chargeAttemptFromPaymentId(checkoutId, chargePaymentIdFor(checkoutId, 2))).toEqual({ cycle: 2, retry: false })
    expect(chargeAttemptFromPaymentId(checkoutId, chargeRetryPaymentIdFor(checkoutId, 2))).toEqual({ cycle: 2, retry: true })
    expect(chargeCycleFromPaymentId(checkoutId, chargeRetryPaymentIdFor(checkoutId, 7))).toBe(7)
    for (const other of [`sc${hex}2rr`, `sc${hex}r`, `sc${hex}123456r`, 'cfpay_1']) expect(chargeAttemptFromPaymentId(checkoutId, other)).toBeNull()
    expect(chargeAttemptFromPaymentId('not-a-uuid', `sc${hex}2r`)).toBeNull()
  })
})
