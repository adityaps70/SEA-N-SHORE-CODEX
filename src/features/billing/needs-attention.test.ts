import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BANK_MANDATE_EXTRA_DAYS,
  closedMandateChargeItem,
  firstChargeMovedItem,
  foundingOrderWaitingItem,
  isNeedsAttentionKey,
  LATE_PAYMENT_DAYS,
  lateAllowanceDays,
  lifetimeMandateItem,
  latePaymentItem,
  lowestExpectedMinor,
  needsAttentionItems,
  paymentDueAt,
  REFUND_REVIEW_ACTIONS,
  refundReviewItem,
  setAsideCancelFailedItem,
  shortPaymentItem,
  splitChecked,
  type NeedsAttentionCandidates,
} from './needs-attention'
import type { LifetimeOrder } from './founding-member-repository'
import type { CheckoutRecord, PaymentRecord } from './subscription-types'

/**
 * Admin › Billing › "Needs attention" (owner, 31 Dec): each rule, detected and not detected, at its thresholds.
 * Placeholder data only.
 */

const DAY = 24 * 60 * 60 * 1000
const MEMBER = '22222222-2222-4222-8222-222222222222'
const COMPANY = '33333333-3333-4333-8333-333333333333'
const DUE = '2027-01-10T04:30:00.000Z'

function checkout(overrides: Partial<CheckoutRecord> = {}): CheckoutRecord {
  return {
    id: '55555555-5555-4555-8555-555555555555', subject: { kind: 'profile', profileId: MEMBER }, createdBy: MEMBER, planCode: 'creator_pro',
    planPriceId: '66666666-6666-4666-8666-666666666666', interval: 'month', amountMinor: 9900, currency: 'INR', environment: 'production',
    providerSubscriptionId: 'sns_sub_placeholder', cfSubscriptionId: null, sessionId: null, status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi',
    startsAt: null, couponFreeUntil: null, chargeMode: 'auto', couponAmountMinor: null, couponPayments: null, trialUntil: null,
    nextChargeAt: DUE, paidThroughAt: null, replacesCheckoutId: null, failureReason: null, lastCheckedAt: null, lastStatusEventAt: null,
    activatedAt: '2027-01-08T04:30:00.000Z', cancelledAt: null, createdAt: '2027-01-08T04:00:00.000Z', updatedAt: '2027-01-08T04:30:00.000Z',
    ...overrides,
  }
}

function payment(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    id: '88888888-8888-4888-8888-888888888888', checkoutId: '55555555-5555-4555-8555-555555555555', subject: { kind: 'profile', profileId: MEMBER },
    providerPaymentId: null, cfPaymentId: null, paymentType: 'CHARGE', amountMinor: 9900, currency: 'INR', status: 'success', rawStatus: 'SUCCESS',
    failureReason: null, periodStart: DUE, periodEnd: '2027-02-10T04:30:00.000Z', scheduledFor: DUE, paidAt: '2027-01-10T06:00:00.000Z',
    createdAt: '2027-01-10T06:00:00.000Z', updatedAt: '2027-01-10T06:00:00.000Z', ...overrides,
  }
}

const at = (base: string, days: number, extraMs = 0) => new Date(Date.parse(base) + days * DAY + extraMs)

describe('(a) a new auto-pay we could not cancel', () => {
  it('is open while the mandate can still take money, one item per mandate', () => {
    const item = setAsideCancelFailedItem({ checkout: checkout({ status: 'replaced', providerStatus: 'ACTIVE', activatedAt: null }), subjectName: 'Placeholder Member', firstFailedAt: DUE, failures: 3 })
    expect(item).toMatchObject({ key: 'mandate_not_cancelled:55555555-5555-4555-8555-555555555555', kind: 'mandate_not_cancelled', at: DUE, amountMinor: 9900, subjectHref: `/admin/users/${MEMBER}` })
    expect(item?.reason).toContain('3 times')
  })

  it('leaves the list once Cashfree reports the mandate cancelled (or it is closed here)', () => {
    for (const providerStatus of ['CANCELLED', 'CUSTOMER_CANCELLED', 'COMPLETED', 'EXPIRED', 'CARD_EXPIRED']) {
      expect(setAsideCancelFailedItem({ checkout: checkout({ status: 'replaced', providerStatus }), subjectName: 'x', firstFailedAt: DUE, failures: 1 })).toBeNull()
    }
    expect(setAsideCancelFailedItem({ checkout: checkout({ status: 'cancelled', providerStatus: null }), subjectName: 'x', firstFailedAt: DUE, failures: 1 })).toBeNull()
  })

  it('links an organization to the organizations admin page', () => {
    const item = setAsideCancelFailedItem({ checkout: checkout({ status: 'replaced', subject: { kind: 'company', companyId: COMPANY }, planCode: 'organization_pro' }), subjectName: 'Placeholder Org', firstFailedAt: DUE, failures: 1 })
    expect(item?.subjectHref).toBe('/admin/organizations')
    expect(item?.reason).toContain('(once)')
  })
})

describe('(b) payments to review for a refund', () => {
  for (const action of ['charge_on_replaced_mandate', 'charge_on_replaced_mandate_credited', 'charge_on_closed_mandate', 'duplicate_cycle_charge']) {
    it(`lists ${action}, keyed by the payment`, () => {
      const item = refundReviewItem({ checkout: checkout({ status: 'replaced' }), subjectName: 'x', eventId: '41', action, flaggedAt: '2027-01-11T00:00:00.000Z', paymentId: payment().id, payment: payment({ amountMinor: 9900 }) })
      expect(item).toMatchObject({ key: `refund_review:${payment().id}`, kind: 'refund_review', amountMinor: 9900, at: payment().paidAt, paymentId: payment().id })
    })
  }

  it('ignores any other audit action, and keys a row without its payment by the audit row', () => {
    expect(refundReviewItem({ checkout: checkout(), subjectName: 'x', eventId: '1', action: 'period_paid', flaggedAt: DUE, paymentId: null, payment: null })).toBeNull()
    expect(refundReviewItem({ checkout: checkout(), subjectName: 'x', eventId: '7', action: 'charge_on_closed_mandate', flaggedAt: DUE, paymentId: null, payment: null })?.key).toBe('refund_review:event-7')
  })
})

describe('(b) charges on a closed mandate, from the data', () => {
  const CLOSED = '2027-01-09T00:00:00.000Z'
  const charge = (checkoutOverrides: Partial<CheckoutRecord>, paymentOverrides: Partial<PaymentRecord> = {}) =>
    closedMandateChargeItem({ checkout: checkout(checkoutOverrides), subjectName: 'x', payment: payment(paymentOverrides), closedAt: CLOSED })

  it('lists a charge on a replaced mandate, and on a set-aside new auto-pay that was never activated, keyed by the payment', () => {
    expect(charge({ status: 'replaced' })).toMatchObject({ key: `refund_review:${payment().id}`, kind: 'refund_review', amountMinor: 9900, paymentId: payment().id })
    expect(charge({ status: 'replaced' })?.reason).toMatch(/^Charged on an auto-pay after it had been replaced by a new one\./)
    expect(charge({ status: 'replaced', activatedAt: null })?.reason).toMatch(/^Charged on a new auto-pay that was set aside \(never activated\)\./)
    expect(charge({ status: 'cancelled' })?.reason).toMatch(/after it was cancelled/)
    expect(charge({ status: 'ended' })?.reason).toMatch(/after it was ended/)
    // At the closing moment counts.
    expect(charge({ status: 'replaced' }, { paidAt: CLOSED })).not.toBeNull()
  })

  it('never lists a charge on an open mandate, one taken before it closed, the ₹1 authorization or a charge that did not go through', () => {
    for (const status of ['active', 'on_hold', 'paused', 'created', 'pending_approval', 'failed'] as const) expect(charge({ status })).toBeNull()
    expect(charge({ status: 'replaced' }, { paidAt: '2027-01-08T23:59:59.000Z' })).toBeNull()
    expect(charge({ status: 'replaced' }, { paymentType: 'AUTH', amountMinor: 100 })).toBeNull()
    expect(charge({ status: 'replaced' }, { status: 'failed' })).toBeNull()
    expect(charge({ status: 'replaced' }, { status: 'pending' })).toBeNull()
  })

  it('is one item with the audit row for the same payment (the audit row wins)', () => {
    const candidates: NeedsAttentionCandidates = { setAsideCancelFailed: [], refundReview: [], closedMandateCharges: [], latePayments: [], firstChargeMoved: [], shortPayments: [], lifetimeMandates: [], foundingOrdersWaiting: [] }
    candidates.refundReview.push({ checkout: checkout({ status: 'replaced' }), subjectName: 'audited', eventId: '3', action: 'charge_on_replaced_mandate', flaggedAt: DUE, paymentId: payment().id, payment: payment() })
    candidates.closedMandateCharges.push({ checkout: checkout({ status: 'replaced' }), subjectName: 'from data', payment: payment(), closedAt: '2027-01-09T00:00:00.000Z' })
    const items = needsAttentionItems(candidates, at(DUE, 1))
    expect(items).toHaveLength(1)
    expect(items[0]!.subjectName).toBe('audited')
  })
})

describe('(c) approved auto-pay whose payment is late', () => {
  const late = (overrides: Partial<CheckoutRecord> = {}, extra: Partial<Parameters<typeof latePaymentItem>[0]> = {}) =>
    ({ checkout: checkout(overrides), subjectName: 'Placeholder Member', dueCovered: false, everPaid: false, latestAttempt: null, ...extra })

  it('is late only MORE than 2 days after the due date (UPI, card)', () => {
    expect(LATE_PAYMENT_DAYS).toBe(2)
    expect(latePaymentItem(late(), at(DUE, 2))).toBeNull()
    const item = latePaymentItem(late(), at(DUE, 2, 1))
    expect(item).toMatchObject({ key: 'payment_late:55555555-5555-4555-8555-555555555555:2027-01-10', kind: 'payment_late', at: DUE })
    expect(item?.reason).toMatch(/^First payment due 10 Jan 2027 not received: 2 days late\. No payment has been attempted\.$/)
    expect(latePaymentItem(late({ paymentMethod: 'card' }), at(DUE, 3))).not.toBeNull()
  })

  it('allows a bank mandate (eNACH, physical NACH) 3 extra days: late after 5', () => {
    expect(BANK_MANDATE_EXTRA_DAYS).toBe(3)
    expect(lateAllowanceDays('enach')).toBe(5)
    expect(lateAllowanceDays('pnach')).toBe(5)
    expect(lateAllowanceDays('upi')).toBe(2)
    expect(lateAllowanceDays(null)).toBe(2)
    expect(latePaymentItem(late({ paymentMethod: 'enach' }), at(DUE, 3))).toBeNull()
    expect(latePaymentItem(late({ paymentMethod: 'enach' }), at(DUE, 5))).toBeNull()
    const item = latePaymentItem(late({ paymentMethod: 'enach' }), at(DUE, 5, 1))
    expect(item?.reason).toContain('bank mandate: 5 days allowed')
  })

  it('says renewal once the mandate has paid before, and what the latest attempt was', () => {
    expect(latePaymentItem(late({}, { everPaid: true, latestAttempt: { status: 'failed', at: DUE } }), at(DUE, 4))?.reason).toMatch(/^Renewal due .* The latest attempt failed\.$/)
    expect(latePaymentItem(late({}, { latestAttempt: { status: 'pending', at: DUE } }), at(DUE, 4))?.reason).toContain('A payment is still pending.')
  })

  it('is not late when a successful payment covers the due date, or the mandate is not approved and charging', () => {
    expect(latePaymentItem(late({}, { dueCovered: true }), at(DUE, 30))).toBeNull()
    for (const status of ['created', 'pending_approval', 'paused', 'cancelled', 'ended', 'replaced', 'failed'] as const) {
      expect(latePaymentItem(late({ status }), at(DUE, 30))).toBeNull()
    }
    expect(latePaymentItem(late({ status: 'on_hold' }), at(DUE, 30))).not.toBeNull()
    expect(latePaymentItem(late({ nextChargeAt: null, paidThroughAt: null }), at(DUE, 30))).toBeNull()
  })

  it('counts a renewal from the end of the paid period, even when Cashfree moved its retry later', () => {
    expect(paymentDueAt({ nextChargeAt: '2027-01-20T00:00:00.000Z', paidThroughAt: DUE })).toBe(Date.parse(DUE))
    expect(paymentDueAt({ nextChargeAt: DUE, paidThroughAt: null })).toBe(Date.parse(DUE))
    expect(paymentDueAt({ nextChargeAt: null, paidThroughAt: DUE })).toBe(Date.parse(DUE))
    expect(latePaymentItem(late({ nextChargeAt: '2027-01-20T00:00:00.000Z', paidThroughAt: DUE }, { everPaid: true }), at(DUE, 3))?.at).toBe(DUE)
  })

  it('a later late renewal of the same mandate is a new item (its due date is in the key)', () => {
    const first = latePaymentItem(late(), at(DUE, 3))!
    const next = latePaymentItem(late({ nextChargeAt: '2027-02-10T04:30:00.000Z' }, { everPaid: true }), at('2027-02-10T04:30:00.000Z', 3))!
    expect(first.key).not.toBe(next.key)
  })
})

describe('(d) Cashfree moved the first payment', () => {
  const moved = (overrides: Partial<CheckoutRecord> = {}, extra: Partial<Parameters<typeof firstChargeMovedItem>[0]> = {}) =>
    ({ checkout: checkout(overrides), subjectName: 'x', sentAt: DUE, cashfreeAt: at(DUE, 9).toISOString(), audited: false, everPaid: false, ...extra })

  it('is listed only when Cashfree\'s date is MORE than 8 days after the date we sent', () => {
    expect(firstChargeMovedItem(moved({}, { cashfreeAt: at(DUE, 8).toISOString() }))).toBeNull()
    expect(firstChargeMovedItem(moved({}, { cashfreeAt: at(DUE, 4).toISOString() }))).toBeNull()
    const item = firstChargeMovedItem(moved({}, { cashfreeAt: at(DUE, 8, 1).toISOString() }))
    expect(item).toMatchObject({ key: 'first_charge_moved:55555555-5555-4555-8555-555555555555', kind: 'first_charge_moved' })
    expect(firstChargeMovedItem(moved())?.reason).toBe('Cashfree\'s first payment date is 19 Jan 2027, 9 days after the date we sent (10 Jan 2027).')
  })

  it('works it out only while the auto-pay is approved and not charged yet; an audited case stays until checked', () => {
    expect(firstChargeMovedItem(moved({}, { everPaid: true }))).toBeNull()
    expect(firstChargeMovedItem(moved({ status: 'pending_approval' }))).toBeNull()
    expect(firstChargeMovedItem(moved({ status: 'cancelled' }, { audited: true }))).not.toBeNull()
  })

  it('never for a mandate our billing job charges (Cashfree schedules nothing), or without both dates', () => {
    expect(firstChargeMovedItem(moved({ chargeMode: 'merchant' }))).toBeNull()
    expect(firstChargeMovedItem(moved({}, { sentAt: null }))).toBeNull()
    expect(firstChargeMovedItem(moved({}, { cashfreeAt: null }))).toBeNull()
  })
})

describe('(e) a payment for less than the price', () => {
  const short = (paymentOverrides: Partial<PaymentRecord>, checkoutOverrides: Partial<CheckoutRecord> = {}, extra: Partial<Parameters<typeof shortPaymentItem>[0]> = {}) =>
    shortPaymentItem({ checkout: checkout(checkoutOverrides), subjectName: 'x', payment: payment(paymentOverrides), expectedMinor: null, audited: false, ...extra })

  it('lists a successful charge below the plan price, keyed by the payment', () => {
    const item = short({ amountMinor: 9800 })
    expect(item).toMatchObject({ key: `short_payment:${payment().id}`, kind: 'short_payment', amountMinor: 9800 })
    expect(item?.reason).toContain('should be ₹99')
    expect(short({ amountMinor: 9900 })).toBeNull()
    expect(short({ amountMinor: 19900 })).toBeNull()
  })

  it('never lists the ₹1 authorization, a failed or pending charge, or a second payment of the same cycle', () => {
    expect(short({ paymentType: 'AUTH', amountMinor: 100 })).toBeNull()
    expect(short({ amountMinor: 100, status: 'failed' })).toBeNull()
    expect(short({ amountMinor: 100, status: 'pending' })).toBeNull()
    expect(short({ amountMinor: 100, rawStatus: 'DUPLICATE_CYCLE' })).toBeNull()
  })

  it('a coupon payment at its discounted price is not less than the price; below the discount it is', () => {
    const coupon = { chargeMode: 'merchant' as const, couponAmountMinor: 4950, couponPayments: 3 }
    expect(lowestExpectedMinor(checkout(coupon))).toBe(4950)
    expect(short({ amountMinor: 4950 }, coupon)).toBeNull()
    expect(short({ amountMinor: 4949 }, coupon)).not.toBeNull()
    // A free-time coupon (Cashfree charges the plan price after the free time) has no discounted price.
    expect(lowestExpectedMinor(checkout({ couponFreeUntil: DUE }))).toBe(9900)
  })

  it('uses the amount the ledger expected when it recorded the payment as too small (a coupon payment after the coupon ran out)', () => {
    const coupon = { chargeMode: 'merchant' as const, couponAmountMinor: 4950, couponPayments: 1 }
    expect(short({ amountMinor: 4950 }, coupon, { audited: true, expectedMinor: 9900 })?.reason).toContain('should be ₹99')
    expect(short({ amountMinor: 9800 }, {}, { audited: true, expectedMinor: null })).not.toBeNull()
  })
})

describe('the list', () => {
  const empty = (): NeedsAttentionCandidates => ({ setAsideCancelFailed: [], refundReview: [], closedMandateCharges: [], latePayments: [], firstChargeMoved: [], shortPayments: [], lifetimeMandates: [], foundingOrdersWaiting: [] })

  it('has one item per key (the audited case wins), newest first', () => {
    const candidates = empty()
    candidates.firstChargeMoved.push(
      { checkout: checkout(), subjectName: 'audited', sentAt: DUE, cashfreeAt: at(DUE, 10).toISOString(), audited: true, everPaid: false },
      { checkout: checkout(), subjectName: 'worked out', sentAt: DUE, cashfreeAt: at(DUE, 12).toISOString(), audited: false, everPaid: false },
    )
    candidates.shortPayments.push({ checkout: checkout(), subjectName: 'short', payment: payment({ id: '99999999-9999-4999-8999-999999999999', amountMinor: 100, paidAt: '2027-03-01T00:00:00.000Z' }), expectedMinor: null, audited: false })
    const items = needsAttentionItems(candidates, at(DUE, 20))
    expect(items.map((item) => item.subjectName)).toEqual(['short', 'audited'])
  })

  it('splits off the items an administrator marked as checked', () => {
    const candidates = empty()
    candidates.latePayments.push({ checkout: checkout(), subjectName: 'x', dueCovered: false, everPaid: false, latestAttempt: null })
    candidates.refundReview.push({ checkout: checkout({ status: 'replaced' }), subjectName: 'y', eventId: '1', action: 'charge_on_replaced_mandate', flaggedAt: DUE, paymentId: payment().id, payment: payment() })
    const items = needsAttentionItems(candidates, at(DUE, 3))
    const { open, checked } = splitChecked(items, [{ key: `refund_review:${payment().id}`, at: '2027-01-12T00:00:00.000Z', byName: 'Placeholder Admin' }])
    expect(open.map((item) => item.kind)).toEqual(['payment_late'])
    expect(checked).toEqual([expect.objectContaining({ kind: 'refund_review', checked: { at: '2027-01-12T00:00:00.000Z', byName: 'Placeholder Admin' } })])
  })

  it('accepts only keys the list can make', () => {
    expect(isNeedsAttentionKey('payment_late:55555555-5555-4555-8555-555555555555:2027-01-10')).toBe(true)
    expect(isNeedsAttentionKey('refund_review:event-12')).toBe(true)
    expect(isNeedsAttentionKey('something_else:1')).toBe(false)
    expect(isNeedsAttentionKey('refund_review:')).toBe(false)
    expect(isNeedsAttentionKey('refund_review:a b')).toBe(false)
    expect(isNeedsAttentionKey(`refund_review:${'a'.repeat(181)}`)).toBe(false)
    expect(isNeedsAttentionKey(42)).toBe(false)
  })
})

describe('the list never changes billing', () => {
  it('reads with SELECT only and writes nothing but its own audit row; it never calls Cashfree or the billing service', () => {
    for (const file of ['needs-attention.ts', 'needs-attention-repository.ts', 'needs-attention-actions.ts']) {
      const source = readFileSync(join(process.cwd(), 'src/features/billing', file), 'utf8')
      expect(source).not.toMatch(/\b(update|delete\s+from|insert\s+into)\s+public\./i)
      expect(source).not.toMatch(/cashfree-subscriptions|subscription-service|subscription-ledger|trial-service|notifications|mailer|sendEmail/)
    }
  })
})

describe('Founding Member review (owner, 1 Jan 2027)', () => {
  const lifetimeMandate = (triggers: ('approved' | 'reread' | 'charged' | 'lifetime_started')[], overrides: Partial<CheckoutRecord> = {}, cancelFailures = 0) =>
    lifetimeMandateItem({ checkout: checkout({ status: 'replaced', ...overrides }), subjectName: 'Placeholder Member', triggers, closedAt: DUE, cancelFailures })

  it('(f) lists a mandate approved, re-read or charged while lifetime is current, cancelled at Cashfree or not', () => {
    for (const trigger of ['approved', 'reread', 'charged'] as const) {
      const open = lifetimeMandate([trigger], { providerStatus: 'ACTIVE' }, 2)
      expect(open).toMatchObject({ key: 'lifetime_mandate:55555555-5555-4555-8555-555555555555', kind: 'lifetime_mandate', at: DUE, amountMinor: 9900 })
      expect(open?.reason).toContain('the Founding Member plan was not changed')
      expect(open?.reason).toContain('failed 2 times')
      expect(lifetimeMandate([trigger], { providerStatus: 'CANCELLED' })?.reason).toContain('Cashfree reports it cancelled')
    }
    expect(lifetimeMandate(['lifetime_started', 'charged'])?.reason).toContain('took a payment')
  })

  it('(f) lists a mandate closed when lifetime started only while Cashfree has not cancelled it', () => {
    expect(lifetimeMandate(['lifetime_started'], { providerStatus: 'ACTIVE' }, 1)?.reason).toContain('failed once')
    expect(lifetimeMandate(['lifetime_started'], { providerStatus: 'CANCELLED' })).toBeNull()
    expect(lifetimeMandate(['lifetime_started'], { providerStatus: 'LINK_EXPIRED' })).toBeNull()
    expect(lifetimeMandate(['lifetime_started'], { status: 'cancelled', providerStatus: 'ACTIVE' })).toBeNull()
  })

  it('a charge while lifetime is current is a refund review', () => {
    expect(REFUND_REVIEW_ACTIONS).toContain('charge_while_lifetime_plan')
    const item = refundReviewItem({ checkout: checkout({ status: 'replaced' }), subjectName: 'Placeholder Member', eventId: '9', action: 'charge_while_lifetime_plan', flaggedAt: DUE, paymentId: payment().id, payment: payment() })
    expect(item).toMatchObject({ kind: 'refund_review', amountMinor: 9900 })
    expect(item?.reason).toContain('Founding Member plan')
  })

  function order(overrides: Partial<LifetimeOrder> = {}): LifetimeOrder {
    return {
      id: '99999999-9999-4999-8999-999999999999', profileId: MEMBER, providerOrderId: 'pln_placeholder', providerSessionId: null, status: 'paid',
      amountMinor: 5_000_000, currency: 'INR', gstRateBasisPoints: 1800, taxableMinor: 4_237_288, gstMinor: 762_712, seatHeldUntil: null,
      termsVersion: '2027-01-v1', termsAcceptedAt: DUE, billingStateCode: '27', billingCompany: null, billingGstin: null,
      providerPaymentId: 'cfpay_placeholder', paidAt: DUE, paidAmountMinor: 5_000_000, failureReason: null, refundDueReason: null, refundStatus: null,
      providerRefundId: null, refundedAt: null, accountSubscriptionId: null, accessGrantedAt: null, accessRevokedAt: null, createdAt: DUE, ...overrides,
    }
  }
  const HOUR = 60 * 60 * 1000
  const waiting = (overrides: Partial<LifetimeOrder> = {}, hoursLater = 3) => foundingOrderWaitingItem({ order: order(overrides), buyerName: 'Placeholder Member' }, at(DUE, 0, hoursLater * HOUR))

  it('(g) lists a paid order still without lifetime access more than 2 hours after the payment', () => {
    expect(waiting({}, 2)).toBeNull()
    const item = waiting({}, 2 + 1 / 60)
    expect(item).toMatchObject({ key: 'founding_order_waiting:99999999-9999-4999-8999-999999999999', kind: 'founding_order_waiting', amountMinor: 5_000_000, at: DUE, interval: null, environment: null, providerSubscriptionId: 'pln_placeholder', subjectHref: `/admin/users/${MEMBER}` })
    expect(item?.reason).toContain('2 hours ago')
    expect(waiting({}, 5)?.reason).toContain('5 hours ago')
    expect(isNeedsAttentionKey(item!.key)).toBe(true)
    expect(isNeedsAttentionKey('lifetime_mandate:55555555-5555-4555-8555-555555555555')).toBe(true)
  })

  it('(g) never lists an order with access, being refunded, refunded or not paid', () => {
    expect(waiting({ accessGrantedAt: DUE })).toBeNull()
    expect(waiting({ refundDueReason: 'wrong_amount' })).toBeNull()
    expect(waiting({ refundStatus: 'pending' })).toBeNull()
    expect(waiting({ status: 'refunded' })).toBeNull()
    expect(waiting({ status: 'created', paidAt: null })).toBeNull()
    expect(waiting({ refundStatus: 'failed' })).not.toBeNull()
  })
})
