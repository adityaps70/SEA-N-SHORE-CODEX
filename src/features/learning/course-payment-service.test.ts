import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db/client', () => ({ query: vi.fn(), withTransaction: vi.fn() }))

import { PaymentProviderError, type PaymentGateway } from '@/features/payments/types'
import type { CoursePaymentOrder } from './course-payment-repository'
import { createCoursePaymentService } from './course-payment-service'

const profileId = '11111111-1111-4111-8111-111111111111'
const courseId = '22222222-2222-4222-8222-222222222222'
const orderId = '33333333-3333-4333-8333-333333333333'
const gatewayId = 'crs_33333333333343338333333333333333'
const now = new Date('2030-01-01T10:00:00.000Z')
const customer = { id: profileId, email: 'officer@example.com', phone: '+919876543210', name: 'Capt. Rao' }

const baseOrder: CoursePaymentOrder = {
  id: orderId,
  courseId,
  profileId,
  courseTitle: 'SIRE 2.0 Masterclass',
  listPriceMinor: 500000,
  discountPriceMinor: 400000,
  amountMinor: 400000,
  currency: 'INR',
  provider: 'cashfree',
  providerOrderId: null,
  providerPaymentId: null,
  providerSessionId: null,
  status: 'created',
  enrollmentId: null,
  enrollmentConfirmedAt: null,
  refundDueReason: null,
  failureReason: null,
  paidAt: null,
  refundedAt: null,
  refundStatus: null,
  refundAttempts: 0,
  providerRefundId: null,
  createdAt: '2030-01-01T09:59:00.000Z',
  planId: null,
  planName: null,
  accessMonths: null,
  promoCode: null,
  promoDiscountMinor: 0,
  billing: { stateCode: null, country: null, company: null, gstin: null },
  invoiceId: null,
  invoiceNumber: null,
  creditNoteId: null,
  creditNoteNumber: null,
}

function makeGateway(overrides: Partial<PaymentGateway> = {}): PaymentGateway {
  return {
    name: 'cashfree',
    requiresCustomerPhone: true,
    currencies: ['INR'],
    createCheckout: vi.fn(async () => ({
      providerOrderId: gatewayId,
      providerSessionId: 'session_1',
      client: { provider: 'cashfree' as const, providerOrderId: gatewayId, paymentSessionId: 'session_1', mode: 'sandbox' as const },
    })),
    restoreCheckout: vi.fn(() => ({ provider: 'cashfree' as const, providerOrderId: gatewayId, paymentSessionId: 'session_1', mode: 'sandbox' as const })),
    confirmOrder: vi.fn(async () => ({ status: 'paid' as const, providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1', amountMinor: 400000, currency: 'INR', lastAttempt: 'succeeded' as const, failureMessage: null })),
    refund: vi.fn(async () => ({ providerRefundId: 'cf_refund_1', status: 'processed' as const })),
    verifyWebhook: vi.fn(() => true),
    ...overrides,
  }
}

function makeRepository() {
  return {
    prepareCheckoutOrder: vi.fn(async () => ({ order: baseOrder, reused: false })),
    attachProviderOrder: vi.fn(async (_id: string, providerOrderId: string, providerSessionId: string | null) => ({ ...baseOrder, providerOrderId, providerSessionId })),
    markOrderFailed: vi.fn(async () => undefined),
    recordAttemptFailure: vi.fn(async () => null),
    getOrderForProfile: vi.fn(async () => ({ ...baseOrder, providerOrderId: gatewayId }) as CoursePaymentOrder | null),
    getOrderForProfileByProviderOrderId: vi.fn(async () => ({ ...baseOrder, providerOrderId: gatewayId }) as CoursePaymentOrder | null),
    getOrderForManager: vi.fn(),
    getOrderById: vi.fn(async () => ({ ...baseOrder, providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1', status: 'paid' }) as CoursePaymentOrder | null),
    findOrderByProviderOrderId: vi.fn(async () => ({ ...baseOrder, providerOrderId: gatewayId }) as CoursePaymentOrder | null),
    confirmPaidOrder: vi.fn(async () => ({ state: 'enrolled', order: { ...baseOrder, status: 'paid', enrollmentConfirmedAt: now.toISOString() } }) as never),
    requestRefund: vi.fn(async () => ({ order: { ...baseOrder, providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1', status: 'paid', refundStatus: 'requested', refundAttempts: 1 } as CoursePaymentOrder, attempt: 1, refundableMinor: 400000 })),
    markRefundPending: vi.fn(async () => ({ ...baseOrder, status: 'paid', refundStatus: 'pending' }) as CoursePaymentOrder | null),
    applyRefundUpdate: vi.fn(async () => null as CoursePaymentOrder | null),
    markOrderRefunded: vi.fn(async () => ({ ...baseOrder, status: 'refunded' }) as CoursePaymentOrder | null),
    recordRefundFailure: vi.fn(async () => null),
    listLearnerPurchases: vi.fn(),
    listCourseSales: vi.fn(),
    getRecentOpenOrder: vi.fn(),
    getRefundDueOrder: vi.fn(),
    isCourseManager: vi.fn(),
    getCourseSlug: vi.fn(),
  }
}

let gateway: PaymentGateway
let repository: ReturnType<typeof makeRepository>
const tx = { query: vi.fn() }
const log = vi.fn()

function service(options: { configured?: boolean; lut?: string | null } = {}) {
  return createCoursePaymentService({
    lutForDate: async () => options.lut ?? null,
    getGateway: async () => (options.configured === false ? null : gateway),
    getGatewayByName: async () => (options.configured === false ? null : gateway),
    repository: repository as never,
    transaction: (async (work: (client: typeof tx) => unknown) => work(tx)) as never,
    log,
    siteUrl: () => 'https://seanshore.example',
    now: () => now,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  gateway = makeGateway()
  repository = makeRepository()
})

describe('course payment service: checkout', () => {
  it('stays safely off when no payment gateway is configured', async () => {
    await expect(service({ configured: false }).startCheckout({ profileId, courseId, customer })).rejects.toMatchObject({ name: 'PaymentsNotConfiguredError' })
    expect(repository.prepareCheckoutOrder).not.toHaveBeenCalled()
  })

  it('asks for a mobile number before creating anything when Cashfree needs one', async () => {
    await expect(service().startCheckout({ profileId, courseId, customer: { ...customer, phone: null } })).rejects.toMatchObject({ name: 'CustomerPhoneRequiredError' })
    expect(repository.prepareCheckoutOrder).not.toHaveBeenCalled()
  })

  it('takes USD off what the gateway can charge until an LUT is saved for the financial year (C4)', async () => {
    gateway = { ...gateway, currencies: ['INR', 'USD'] }
    await service().startCheckout({ profileId, courseId, customer, billing: { stateCode: '27' } })
    expect(repository.prepareCheckoutOrder).toHaveBeenLastCalledWith(expect.objectContaining({ currencies: ['INR'], billing: { stateCode: '27' } }))
    await service({ lut: 'AD2704260012345' }).startCheckout({ profileId, courseId, customer })
    expect(repository.prepareCheckoutOrder).toHaveBeenLastCalledWith(expect.objectContaining({ currencies: ['INR', 'USD'] }))
  })

  it('creates a crs_ gateway order for the stored amount with return and webhook URLs', async () => {
    const session = await service().startCheckout({ profileId, courseId, customer })
    expect(repository.prepareCheckoutOrder).toHaveBeenCalledWith({ profileId, courseId, provider: 'cashfree', currencies: ['INR'], planId: null, promoCode: null, billing: null, batchId: null, now })
    expect(gateway.createCheckout).toHaveBeenCalledWith(expect.objectContaining({
      gatewayOrderId: gatewayId,
      amountMinor: 400000,
      currency: 'INR',
      description: 'SIRE 2.0 Masterclass',
      returnUrl: `https://seanshore.example/payments/return?order=${gatewayId}`,
      notifyUrl: 'https://seanshore.example/api/payments/cashfree/webhook',
      expiresAt: new Date(now.getTime() + 30 * 60_000),
    }))
    expect(repository.attachProviderOrder).toHaveBeenCalledWith(orderId, gatewayId, 'session_1')
    expect(session).toMatchObject({ orderId, amountMinor: 400000, client: { provider: 'cashfree', paymentSessionId: 'session_1' } })
  })

  it('reopens the same checkout on a double click instead of creating a second order', async () => {
    repository.prepareCheckoutOrder.mockResolvedValueOnce({ order: { ...baseOrder, providerOrderId: gatewayId, providerSessionId: 'session_1' }, reused: true })
    await service().startCheckout({ profileId, courseId, customer })
    expect(gateway.createCheckout).not.toHaveBeenCalled()
    expect(gateway.restoreCheckout).toHaveBeenCalled()
  })

  it('marks the order failed and says the gateway is unavailable when order creation fails', async () => {
    gateway = makeGateway({ createCheckout: vi.fn(async () => { throw new PaymentProviderError('provider_unreachable') }) })
    await expect(service().startCheckout({ profileId, courseId, customer })).rejects.toMatchObject({ name: 'PaymentGatewayUnavailableError' })
    expect(repository.markOrderFailed).toHaveBeenCalledWith(orderId, 'provider_order_failed')
  })

  it('asks for another number when the gateway rejects the phone', async () => {
    gateway = makeGateway({ createCheckout: vi.fn(async () => { throw new PaymentProviderError('provider_request_failed', 400, 'customer_phone is invalid') }) })
    await expect(service().startCheckout({ profileId, courseId, customer })).rejects.toMatchObject({ name: 'CustomerPhoneRejectedError' })
  })
})

describe('course payment service: confirming', () => {
  it('only enrolls after the gateway says the order is paid', async () => {
    const outcome = await service().confirmCheckout({ profileId, orderId })
    expect(gateway.confirmOrder).toHaveBeenCalledWith(gatewayId, undefined)
    expect(repository.confirmPaidOrder).toHaveBeenCalledWith(tx, expect.objectContaining({ orderId, providerPaymentId: 'cf_pay_1', amountMinor: 400000, currency: 'INR', actor: { type: 'member', profileId } }))
    expect(outcome.state).toBe('enrolled')
  })

  it('reports processing, failed and expired checkouts without enrolling', async () => {
    gateway = makeGateway({ confirmOrder: vi.fn(async () => ({ status: 'pending' as const, providerOrderId: gatewayId, providerPaymentId: null, amountMinor: null, currency: null, lastAttempt: 'processing' as const, failureMessage: null })) })
    await expect(service().confirmCheckout({ profileId, orderId })).resolves.toMatchObject({ state: 'processing' })

    gateway = makeGateway({ confirmOrder: vi.fn(async () => ({ status: 'failed' as const, providerOrderId: gatewayId, providerPaymentId: null, amountMinor: null, currency: null, lastAttempt: 'failed' as const, failureMessage: 'Card declined.' })) })
    await expect(service().confirmCheckout({ profileId, orderId })).resolves.toMatchObject({ state: 'failed', message: 'Card declined.' })

    gateway = makeGateway({ confirmOrder: vi.fn(async () => ({ status: 'cancelled' as const, providerOrderId: gatewayId, providerPaymentId: null, amountMinor: null, currency: null, lastAttempt: 'none' as const, failureMessage: null })) })
    await expect(service().confirmCheckout({ profileId, orderId })).resolves.toMatchObject({ state: 'expired' })
    expect(repository.markOrderFailed).toHaveBeenCalledWith(orderId, 'checkout_expired')
    expect(repository.confirmPaidOrder).not.toHaveBeenCalled()
  })

  it('does not call the gateway again for an order that is already paid', async () => {
    repository.getOrderForProfile.mockResolvedValueOnce({ ...baseOrder, status: 'paid', providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1' })
    await service().confirmCheckout({ profileId, orderId })
    expect(gateway.confirmOrder).not.toHaveBeenCalled()
    expect(repository.confirmPaidOrder).toHaveBeenCalledWith(tx, { orderId, providerPaymentId: 'cf_pay_1' })
  })

  it('refunds straight away when the payment could not unlock the course', async () => {
    repository.confirmPaidOrder.mockResolvedValueOnce({ state: 'refund_due', reason: 'already_enrolled', order: { ...baseOrder, status: 'paid', providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1' } } as never)
    const outcome = await service().confirmCheckout({ profileId, orderId })
    expect(gateway.refund).toHaveBeenCalledWith(expect.objectContaining({ refundId: 'rf333333333333433383333333333333331', amountMinor: 400000 }))
    expect(outcome.state).toBe('refunded')
  })

  it('refuses an order that is not the learner’s', async () => {
    repository.getOrderForProfile.mockResolvedValueOnce(null)
    await expect(service().confirmCheckout({ profileId, orderId })).rejects.toMatchObject({ code: 'order_not_found' })
    expect(gateway.confirmOrder).not.toHaveBeenCalled()
  })
})

describe('course payment service: webhooks', () => {
  it('enrolls from a verified payment success inside the webhook transaction, using the payment time', async () => {
    const result = await service().applyGatewayEvent(tx, {
      kind: 'payment_succeeded', provider: 'cashfree', providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1', amountMinor: 400000, currency: 'INR', occurredAt: '2030-01-01T09:58:00+00:00',
    })
    expect(result).toMatchObject({ handled: true })
    expect(result.afterCommit).toBeUndefined()
    expect(repository.confirmPaidOrder).toHaveBeenCalledWith(tx, expect.objectContaining({ orderId, providerOrderId: gatewayId, actor: { type: 'provider' }, now: new Date('2030-01-01T09:58:00Z') }))
  })

  it('schedules the refund after commit when a paid order is refund due', async () => {
    repository.confirmPaidOrder.mockResolvedValueOnce({ state: 'refund_due', reason: 'already_enrolled', order: { ...baseOrder, status: 'paid', providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1' } } as never)
    const result = await service().applyGatewayEvent(tx, {
      kind: 'payment_succeeded', provider: 'cashfree', providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1', amountMinor: 400000, currency: 'INR', occurredAt: null,
    })
    expect(gateway.refund).not.toHaveBeenCalled()
    await result.afterCommit?.()
    expect(gateway.refund).toHaveBeenCalledOnce()
  })

  it('notes failed attempts and refund webhooks', async () => {
    await service().applyGatewayEvent(tx, { kind: 'payment_failed', provider: 'cashfree', providerOrderId: gatewayId, providerPaymentId: 'cf_pay_2', reason: 'Insufficient funds', dropped: false })
    expect(repository.recordAttemptFailure).toHaveBeenCalledWith(tx, expect.objectContaining({ reason: 'Insufficient funds', dropped: false }))

    await service().applyGatewayEvent(tx, { kind: 'refund_updated', provider: 'cashfree', providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1', providerRefundId: 'cf_refund_1', refundId: null, amountMinor: 400000, status: 'processed' })
    expect(repository.applyRefundUpdate).toHaveBeenCalledWith(tx, orderId, { providerRefundId: 'cf_refund_1', amountMinor: 400000, status: 'processed', actor: { type: 'provider' } })

    // The amount goes along, so a partial or pending refund keeps access (decided with the order locked).
    await service().applyGatewayEvent(tx, { kind: 'refund_updated', provider: 'cashfree', providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1', providerRefundId: 'cf_refund_3', refundId: null, amountMinor: 100000, status: 'pending' })
    expect(repository.applyRefundUpdate).toHaveBeenLastCalledWith(tx, orderId, { providerRefundId: 'cf_refund_3', amountMinor: 100000, status: 'pending', actor: { type: 'provider' } })
    expect(repository.markOrderRefunded).not.toHaveBeenCalled()

    await service().applyGatewayEvent(tx, { kind: 'refund_updated', provider: 'cashfree', providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1', providerRefundId: 'cf_refund_2', refundId: null, amountMinor: 400000, status: 'failed' })
    expect(repository.recordRefundFailure).toHaveBeenCalledWith(tx, expect.objectContaining({ orderId, reason: 'gateway_refund_failed' }))
  })

  it('ignores orders it does not know', async () => {
    repository.findOrderByProviderOrderId.mockResolvedValueOnce(null)
    await expect(service().applyGatewayEvent(tx, { kind: 'payment_failed', provider: 'cashfree', providerOrderId: gatewayId, providerPaymentId: null, reason: 'x', dropped: true }))
      .resolves.toEqual({ handled: false, reason: 'order_unknown' })
  })
})

describe('course payment service: refunds', () => {
  it('requests, refunds through the gateway that took the money, then marks the order refunded', async () => {
    const outcome = await service().refundOrder({ orderId, actor: { type: 'admin', profileId }, reason: 'admin_refund' })
    expect(repository.requestRefund).toHaveBeenCalledWith(tx, { orderId, actor: { type: 'admin', profileId }, reason: 'admin_refund' })
    expect(gateway.refund).toHaveBeenCalledWith({ providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1', amountMinor: 400000, currency: 'INR', refundId: 'rf333333333333433383333333333333331', note: 'Sea N Shore course refund' })
    expect(repository.markOrderRefunded).toHaveBeenCalledWith(tx, orderId, expect.objectContaining({ providerRefundId: 'cf_refund_1', refundStatus: 'processed' }))
    expect(outcome.state).toBe('refunded')
  })

  it('records a failed refund so it can be retried, and never marks the order refunded', async () => {
    gateway = makeGateway({ refund: vi.fn(async () => { throw new PaymentProviderError('provider_request_failed', 400, 'Refund amount exceeds.') }) })
    await expect(service().refundOrder({ orderId, actor: { type: 'admin', profileId }, reason: 'admin_refund' })).rejects.toMatchObject({ name: 'RefundFailedError', providerMessage: 'Refund amount exceeds.' })
    expect(repository.recordRefundFailure).toHaveBeenCalledWith(tx, expect.objectContaining({ orderId, reason: 'Refund amount exceeds.' }))
    expect(repository.markOrderRefunded).not.toHaveBeenCalled()
  })

  it('says a pending refund is on its way', async () => {
    gateway = makeGateway({ refund: vi.fn(async () => ({ providerRefundId: 'cf_refund_1', status: 'pending' as const })) })
    await expect(service().refundOrder({ orderId, actor: { type: 'organizer', profileId }, reason: 'course_team_refund' })).resolves.toMatchObject({ state: 'refund_pending' })
    // A pending refund does not end access: the order is only marked pending until Cashfree confirms it.
    expect(repository.markRefundPending).toHaveBeenCalledWith(tx, orderId, expect.objectContaining({ providerRefundId: 'cf_refund_1' }))
    expect(repository.markOrderRefunded).not.toHaveBeenCalled()
  })

  it('after a partial refund, refunds only what is left of the price', async () => {
    repository.requestRefund.mockResolvedValueOnce({ order: { ...baseOrder, providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1', status: 'paid', refundStatus: 'requested', refundAttempts: 1 } as CoursePaymentOrder, attempt: 1, refundableMinor: 300000 })
    const outcome = await service().refundOrder({ orderId, actor: { type: 'admin', profileId }, reason: 'admin_refund' })
    expect(gateway.refund).toHaveBeenCalledWith(expect.objectContaining({ amountMinor: 300000 }))
    expect(outcome).toMatchObject({ state: 'refunded', amountMinor: 300000 })
  })
})

describe('course payment service: enrol free with a code (owner, 28 Dec)', () => {
  const enrolment = { enrollmentId: '44444444-4444-4444-8444-444444444444', courseId, redemptionId: '55555555-5555-4555-8555-555555555555' }

  function withFreeEnrolment(cancelledCheckout: { orderId: string; provider: 'cashfree'; providerOrderId: string } | null) {
    const enrolWithFreeCode = vi.fn(async () => ({ ...enrolment, cancelledCheckout }))
    Object.assign(repository, { enrolWithFreeCode })
    return enrolWithFreeCode
  }

  it('enrols without a gateway, and stops the cancelled checkout at Cashfree after the enrolment', async () => {
    const cancelOrder = vi.fn(async () => undefined)
    gateway = makeGateway({ cancelOrder })
    const enrol = withFreeEnrolment({ orderId, provider: 'cashfree', providerOrderId: gatewayId })
    const result = await service().enrolWithFreeCode({ profileId, courseId, promoCode: 'FIXTURE100', planId: null })
    expect(enrol).toHaveBeenCalledWith({ profileId, courseId, promoCode: 'FIXTURE100', planId: null, batchId: null, now })
    expect(cancelOrder).toHaveBeenCalledWith(gatewayId)
    expect(enrol.mock.invocationCallOrder[0]!).toBeLessThan(cancelOrder.mock.invocationCallOrder[0]!)
    expect(result.enrollmentId).toBe(enrolment.enrollmentId)
    expect(gateway.createCheckout).not.toHaveBeenCalled()
  })

  it('keeps the enrolment when Cashfree cannot stop the order, and logs it without payment ids or secrets', async () => {
    gateway = makeGateway({ cancelOrder: vi.fn(async () => { throw new PaymentProviderError('provider_request_failed', 400, 'order is already paid') }) })
    withFreeEnrolment({ orderId, provider: 'cashfree', providerOrderId: gatewayId })
    await expect(service().enrolWithFreeCode({ profileId, courseId, promoCode: 'FIXTURE100' })).resolves.toMatchObject({ enrollmentId: enrolment.enrollmentId })
    expect(log).toHaveBeenCalledWith('course_free_code_gateway_cancel_failed', { orderId, provider: 'cashfree', message: 'provider_request_failed:400' })
    expect(JSON.stringify(log.mock.calls)).not.toContain(gatewayId)
  })

  it('works with no gateway configured, with a gateway that cannot cancel, and with no open checkout', async () => {
    withFreeEnrolment({ orderId, provider: 'cashfree', providerOrderId: gatewayId })
    await expect(service({ configured: false }).enrolWithFreeCode({ profileId, courseId, promoCode: 'FIXTURE100' })).resolves.toMatchObject({ enrollmentId: enrolment.enrollmentId })
    await expect(service().enrolWithFreeCode({ profileId, courseId, promoCode: 'FIXTURE100' })).resolves.toMatchObject({ enrollmentId: enrolment.enrollmentId })
    const cancelOrder = vi.fn(async () => undefined)
    gateway = makeGateway({ cancelOrder })
    withFreeEnrolment(null)
    await service().enrolWithFreeCode({ profileId, courseId, promoCode: 'FIXTURE100' })
    expect(cancelOrder).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it('refunds a payment that arrives for a checkout given up for a free code (webhook)', async () => {
    const paid = { ...baseOrder, providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1', status: 'paid' as const }
    repository.confirmPaidOrder.mockResolvedValueOnce({ state: 'refund_due', order: paid, reason: 'free_code_enrolled' } as never)
    const handled = await service().applyGatewayEvent(tx as never, { kind: 'payment_succeeded', provider: 'cashfree', providerOrderId: gatewayId, providerPaymentId: 'cf_pay_1', amountMinor: 400000, currency: 'INR', occurredAt: null } as never)
    expect(handled).toMatchObject({ handled: true })
    if (handled.handled) await handled.afterCommit?.()
    expect(gateway.refund).toHaveBeenCalledWith(expect.objectContaining({ providerOrderId: gatewayId, amountMinor: 400000 }))
  })
})
