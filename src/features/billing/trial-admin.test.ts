import { describe, expect, it } from 'vitest'
import type { AdminTrialRow } from './subscription-repository'
import type { AccessRecord, CheckoutRecord, PaymentRecord, TrialRecord } from './subscription-types'
import {
  accountIdFromText,
  adminTrialSummary,
  autoRenewOffAt,
  CHARGED_AFTER_AUTO_RENEW_OFF_LABEL,
  chargedAfterAutoRenewOff,
  firstChargeOn,
  formatIstTime,
  formatSwitchMoment,
  mandateTrialsInEffect,
  parseTrialTypeFilter,
  withinRefundWindow,
} from './trial-admin'

const MEMBER = '22222222-2222-4222-8222-222222222222'
const STARTED = '2027-01-05T04:30:00.000Z'
const FREE_UNTIL = '2027-02-05T04:30:00.000Z'
const PAID = '2027-02-05T06:00:00.000Z'

function trial(overrides: Partial<TrialRecord> = {}): TrialRecord {
  return {
    id: '44444444-4444-4444-8444-444444444444', subject: { kind: 'profile', profileId: MEMBER }, planCode: 'creator_pro',
    startedBy: MEMBER, startedAt: STARTED, endsAt: FREE_UNTIL, endedAt: null, endedReason: null, extendedBy: null, extendedAt: null,
    reminder7dSentAt: null, reminder1dSentAt: null, terms: 'mandate', checkoutId: '55555555-5555-4555-8555-555555555555',
    createdAt: STARTED, updatedAt: STARTED, ...overrides,
  }
}

function checkout(overrides: Partial<CheckoutRecord> = {}): CheckoutRecord {
  return {
    id: '55555555-5555-4555-8555-555555555555', subject: { kind: 'profile', profileId: MEMBER }, createdBy: MEMBER, planCode: 'creator_pro',
    planPriceId: '66666666-6666-4666-8666-666666666666', interval: 'month', amountMinor: 49900, currency: 'INR', environment: 'sandbox',
    providerSubscriptionId: 'sns_sub_placeholder', cfSubscriptionId: null, sessionId: null, status: 'active', providerStatus: 'ACTIVE',
    paymentMethod: 'upi', startsAt: FREE_UNTIL, couponFreeUntil: null, trialUntil: FREE_UNTIL, nextChargeAt: FREE_UNTIL, paidThroughAt: null,
    replacesCheckoutId: null, failureReason: null, lastCheckedAt: null, lastStatusEventAt: null, activatedAt: STARTED, cancelledAt: null,
    createdAt: STARTED, updatedAt: STARTED, ...overrides,
  }
}

function access(overrides: Partial<AccessRecord> = {}): AccessRecord {
  return {
    id: '77777777-7777-4777-8777-777777777777', subject: { kind: 'profile', profileId: MEMBER }, planCode: 'creator_pro', status: 'active',
    billingProvider: 'cashfree', providerSubscriptionId: 'sns_sub_placeholder', periodStartedAt: STARTED, periodEndsAt: '2027-02-08T04:30:00.000Z',
    cancelAtPeriodEnd: false, createdAt: STARTED, updatedAt: STARTED, ...overrides,
  }
}

function payment(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    id: '88888888-8888-4888-8888-888888888888', checkoutId: '55555555-5555-4555-8555-555555555555', subject: { kind: 'profile', profileId: MEMBER },
    providerPaymentId: null, cfPaymentId: null, paymentType: 'CHARGE', amountMinor: 49900, currency: 'INR', status: 'success', rawStatus: 'SUCCESS',
    failureReason: null, periodStart: FREE_UNTIL, periodEnd: '2027-03-05T04:30:00.000Z', scheduledFor: FREE_UNTIL, paidAt: PAID,
    createdAt: PAID, updatedAt: PAID, ...overrides,
  }
}

function row(overrides: Partial<AdminTrialRow> = {}): AdminTrialRow {
  return { trial: trial(), access: access(), subjectName: 'Placeholder Member', subjectHref: `/admin/users/${MEMBER}`, checkout: checkout(), firstCharge: null, pausedAt: null, ...overrides }
}

describe('the switch moment', () => {
  it('reads 1 Jan 2027, 00:00 IST and is in effect from that instant', () => {
    expect(formatSwitchMoment()).toBe('1 Jan 2027, 00:00 IST')
    expect(mandateTrialsInEffect(new Date('2026-12-31T18:29:59.999Z'))).toBe(false)
    expect(mandateTrialsInEffect(new Date('2026-12-31T18:30:00.000Z'))).toBe(true)
    expect(formatIstTime(PAID)).toBe('5 Feb 2027, 11:30 IST')
    expect(formatIstTime(null)).toBeNull()
  })
})

describe('trial type filter', () => {
  it('reads auto-pay and no-payment, and anything else as every trial', () => {
    expect(parseTrialTypeFilter('auto-pay')).toBe('mandate')
    expect(parseTrialTypeFilter('no-payment')).toBe('no_payment')
    for (const value of [undefined, null, '', 'mandate', 'all']) expect(parseTrialTypeFilter(value)).toBeNull()
  })
})

describe('when auto-renew was turned off', () => {
  it('is the checkout’s cancelled time for a cancelled or ended mandate, the pause time for a paused one, and none otherwise', () => {
    expect(autoRenewOffAt(checkout({ status: 'cancelled', cancelledAt: '2027-02-06T05:00:00.000Z' }))).toBe('2027-02-06T05:00:00.000Z')
    expect(autoRenewOffAt(checkout({ status: 'ended', cancelledAt: '2027-02-07T05:00:00.000Z' }))).toBe('2027-02-07T05:00:00.000Z')
    expect(autoRenewOffAt(checkout({ status: 'paused' }), '2027-02-06T07:00:00.000Z')).toBe('2027-02-06T07:00:00.000Z')
    expect(autoRenewOffAt(checkout({ status: 'replaced', cancelledAt: '2027-02-06T05:00:00.000Z' }))).toBeNull()
    expect(autoRenewOffAt(checkout({ status: 'active' }), '2027-02-06T07:00:00.000Z')).toBeNull()
    expect(autoRenewOffAt(null)).toBeNull()
  })
})

describe('first payment date', () => {
  it('is the next charge date until paid (else the start, else free-until), then the payment’s scheduled date', () => {
    expect(firstChargeOn(checkout({ nextChargeAt: '2027-02-06T04:30:00.000Z' }), null)).toBe('2027-02-06T04:30:00.000Z')
    expect(firstChargeOn(checkout({ nextChargeAt: null }), null)).toBe(FREE_UNTIL)
    expect(firstChargeOn(checkout({ nextChargeAt: null, startsAt: null }), null)).toBe(FREE_UNTIL)
    expect(firstChargeOn(checkout({ nextChargeAt: '2027-03-05T04:30:00.000Z' }), payment())).toBe(FREE_UNTIL)
    expect(firstChargeOn(checkout({ nextChargeAt: '2027-02-06T04:30:00.000Z' }), payment({ status: 'failed' }))).toBe('2027-02-06T04:30:00.000Z')
  })
})

describe('the 48-hour refund marker', () => {
  const at = (hours: number) => new Date(Date.parse(PAID) + hours * 3_600_000).toISOString()

  it('marks auto-renew turned off from the first payment up to 48 hours after it', () => {
    expect(withinRefundWindow({ enabled: true, firstPaidAt: PAID, autoRenewOffAt: at(0) })).toBe(true)
    expect(withinRefundWindow({ enabled: true, firstPaidAt: PAID, autoRenewOffAt: at(47.9) })).toBe(true)
    expect(withinRefundWindow({ enabled: true, firstPaidAt: PAID, autoRenewOffAt: at(48) })).toBe(true)
  })

  it('never marks it later, before the payment, without a payment, or while the switch is off', () => {
    expect(withinRefundWindow({ enabled: true, firstPaidAt: PAID, autoRenewOffAt: at(48.01) })).toBe(false)
    expect(withinRefundWindow({ enabled: true, firstPaidAt: PAID, autoRenewOffAt: at(-1) })).toBe(false)
    expect(withinRefundWindow({ enabled: true, firstPaidAt: null, autoRenewOffAt: at(1) })).toBe(false)
    expect(withinRefundWindow({ enabled: true, firstPaidAt: PAID, autoRenewOffAt: null })).toBe(false)
    expect(withinRefundWindow({ enabled: false, firstPaidAt: PAID, autoRenewOffAt: at(1) })).toBe(false)
    expect(withinRefundWindow({ enabled: true, firstPaidAt: 'not a time', autoRenewOffAt: at(1) })).toBe(false)
  })
})

describe('charged after auto-renew was turned off (owner 13 Dec)', () => {
  const at = (hours: number) => new Date(Date.parse(PAID) + hours * 3600_000).toISOString()

  it('marks a first payment taken after auto-renew had been turned off, and nothing else', () => {
    expect(CHARGED_AFTER_AUTO_RENEW_OFF_LABEL).toBe('Charged after auto-renew was turned off')
    expect(chargedAfterAutoRenewOff({ firstPaidAt: PAID, autoRenewOffAt: at(-1) })).toBe(true)
    expect(chargedAfterAutoRenewOff({ firstPaidAt: PAID, autoRenewOffAt: at(-24 * 3) })).toBe(true)
    expect(chargedAfterAutoRenewOff({ firstPaidAt: PAID, autoRenewOffAt: at(-0.001) })).toBe(true)
    // At or after the payment: the 48-hour marker's case, not this one.
    expect(chargedAfterAutoRenewOff({ firstPaidAt: PAID, autoRenewOffAt: at(0) })).toBe(false)
    expect(chargedAfterAutoRenewOff({ firstPaidAt: PAID, autoRenewOffAt: at(1) })).toBe(false)
    expect(chargedAfterAutoRenewOff({ firstPaidAt: null, autoRenewOffAt: at(-1) })).toBe(false)
    expect(chargedAfterAutoRenewOff({ firstPaidAt: PAID, autoRenewOffAt: null })).toBe(false)
    expect(chargedAfterAutoRenewOff({ firstPaidAt: 'not a time', autoRenewOffAt: at(-1) })).toBe(false)
  })
})

describe('pasted account ids', () => {
  it('takes the id from the id itself or an admin link, in lower case', () => {
    expect(accountIdFromText(` ${MEMBER.toUpperCase()} `)).toBe(MEMBER)
    expect(accountIdFromText(`https://seanshore.example/admin/users/${MEMBER}?tab=access`)).toBe(MEMBER)
    expect(accountIdFromText('Placeholder Member')).toBeNull()
    expect(accountIdFromText(undefined)).toBeNull()
  })
})

describe('what the trials list shows', () => {
  const during = new Date('2027-01-20T04:30:00.000Z')
  const after = new Date('2027-02-06T06:00:00.000Z')

  it('shows a running auto-pay trial with its mandate facts and no extend / end', () => {
    const summary = adminTrialSummary(row(), { now: during, refundWindow48h: true })
    expect(summary).toMatchObject({ terms: 'mandate', typeLabel: 'Auto-pay trial', running: true, canChange: false, outcome: { label: 'Running · 16 days left', tone: 'info' } })
    expect(summary.autoPay).toEqual({ freeUntil: FREE_UNTIL, firstChargeOn: FREE_UNTIL, firstCharge: null, firstPaidAt: null, autoRenewOffAt: null, refundMarker: false, chargedAfterOff: false })
  })

  it('marks a paid trial whose auto-renew was turned off within 48 hours, only while the switch is on', () => {
    const paid = row({
      trial: trial({ endedAt: PAID, endedReason: 'converted' }),
      checkout: checkout({ status: 'cancelled', cancelledAt: '2027-02-06T05:00:00.000Z', nextChargeAt: '2027-03-05T04:30:00.000Z' }),
      firstCharge: payment(),
    })
    expect(adminTrialSummary(paid, { now: after, refundWindow48h: true })).toMatchObject({
      running: false, outcome: { label: 'First payment taken', tone: 'success' },
      autoPay: { firstPaidAt: PAID, firstChargeOn: FREE_UNTIL, autoRenewOffAt: '2027-02-06T05:00:00.000Z', refundMarker: true, chargedAfterOff: false },
    })
    expect(adminTrialSummary(paid, { now: after, refundWindow48h: false }).autoPay?.refundMarker).toBe(false)
    const late = { ...paid, checkout: checkout({ status: 'cancelled', cancelledAt: '2027-02-08T06:00:01.000Z' }) }
    expect(adminTrialSummary(late, { now: after, refundWindow48h: true }).autoPay?.refundMarker).toBe(false)
  })

  it('marks a first payment taken after auto-renew had been turned off, whatever the 48-hour switch says (owner 13 Dec)', () => {
    const charged = row({
      trial: trial({ endedAt: PAID, endedReason: 'converted' }),
      // Turned off on 4 Feb, after the pre-debit notice; Cashfree still took the payment on 5 Feb.
      checkout: checkout({ status: 'cancelled', cancelledAt: '2027-02-04T10:00:00.000Z' }),
      firstCharge: payment(),
    })
    for (const refundWindow48h of [true, false]) {
      expect(adminTrialSummary(charged, { now: after, refundWindow48h })).toMatchObject({
        outcome: { label: 'First payment taken' },
        autoPay: { firstPaidAt: PAID, autoRenewOffAt: '2027-02-04T10:00:00.000Z', refundMarker: false, chargedAfterOff: true },
      })
    }
    // Paused before the payment (the mandate_paused audit time) counts too.
    const paused = row({ checkout: checkout({ status: 'paused' }), firstCharge: payment(), pausedAt: '2027-02-04T10:00:00.000Z' })
    expect(adminTrialSummary(paused, { now: after, refundWindow48h: false }).autoPay?.chargedAfterOff).toBe(true)
    // Turned off before the payment and nothing was taken: no marker.
    const stopped = row({ checkout: checkout({ status: 'cancelled', cancelledAt: '2027-02-04T10:00:00.000Z' }), access: access({ status: 'cancelled' }) })
    expect(adminTrialSummary(stopped, { now: after, refundWindow48h: true }).autoPay?.chargedAfterOff).toBe(false)
    // A failed payment after auto-renew was off: no marker either.
    const failed = row({ checkout: checkout({ status: 'cancelled', cancelledAt: '2027-02-04T10:00:00.000Z' }), firstCharge: payment({ status: 'failed', paidAt: null }) })
    expect(adminTrialSummary(failed, { now: after, refundWindow48h: true }).autoPay?.chargedAfterOff).toBe(false)
  })

  it('shows a failed first payment as waiting, and one turned off before the payment as such (never marked)', () => {
    const failed = adminTrialSummary(row({ firstCharge: payment({ status: 'failed', paidAt: null, failureReason: 'Insufficient balance' }), access: access({ status: 'past_due' }) }), { now: after, refundWindow48h: true })
    expect(failed).toMatchObject({ running: false, outcome: { label: 'Waiting for the first payment' }, autoPay: { firstPaidAt: null, refundMarker: false } })
    const stopped = adminTrialSummary(row({ checkout: checkout({ status: 'cancelled', cancelledAt: '2027-01-10T04:30:00.000Z' }), access: access({ status: 'cancelled' }) }), { now: during, refundWindow48h: true })
    expect(stopped).toMatchObject({ running: false, outcome: { label: 'Auto-renew turned off before the first payment' }, autoPay: { autoRenewOffAt: '2027-01-10T04:30:00.000Z', refundMarker: false } })
    expect(adminTrialSummary(row({ trial: trial({ endedAt: after.toISOString(), endedReason: 'expired' }) }), { now: after, refundWindow48h: true }).outcome.label).toBe('Ended without a payment')
  })

  it('keeps the no-payment trial exactly as before, with extend / end while it runs', () => {
    const old = row({
      trial: trial({ terms: 'no_payment', checkoutId: null, startedAt: '2026-11-01T04:30:00.000Z', endsAt: '2027-02-01T04:30:00.000Z' }),
      access: access({ status: 'trialing', billingProvider: 'trial', providerSubscriptionId: 'trial_44444444-4444-4444-8444-444444444444' }),
      checkout: null,
    })
    expect(adminTrialSummary(old, { now: during, refundWindow48h: true })).toMatchObject({
      terms: 'no_payment', typeLabel: 'No-payment trial (old terms)', running: true, canChange: true, autoPay: null, outcome: { label: 'Running · 12 days left' },
    })
    const converted = { ...old, trial: trial({ terms: 'no_payment', checkoutId: null, endedAt: '2027-01-15T04:30:00.000Z', endedReason: 'converted' as const }), access: access() }
    expect(adminTrialSummary(converted, { now: during, refundWindow48h: true })).toMatchObject({ running: false, canChange: false, outcome: { label: 'Converted to a paid plan' } })
    const ended = { ...old, trial: trial({ terms: 'no_payment', checkoutId: null, endedAt: '2027-01-15T04:30:00.000Z', endedReason: 'admin_ended' as const }), access: access({ status: 'expired', billingProvider: 'trial' }) }
    expect(adminTrialSummary(ended, { now: during, refundWindow48h: true }).outcome.label).toBe('Ended by the team')
  })
})

describe('owner 31 Dec: is the database ready for trials charged by our billing job?', () => {
  it('only when the checkout check has a branch for a trial checkout with no coupon discount', async () => {
    const { merchantTrialConstraintAllows } = await import('./trial-admin-repository')
    // Migration 0115 as applied: 'merchant' only with a 1–99% coupon discount.
    const today = "CHECK ((((charge_mode = 'auto'::text) AND (coupon_amount_minor IS NULL) AND (coupon_payments IS NULL)) OR ((charge_mode = 'merchant'::text) AND (coupon_amount_minor IS NOT NULL) AND (coupon_payments IS NOT NULL))))"
    expect(merchantTrialConstraintAllows(today)).toBe(false)
    expect(merchantTrialConstraintAllows(null)).toBe(false)
    expect(merchantTrialConstraintAllows(`${today.slice(0, -2)} OR ((charge_mode = 'merchant'::text) AND (coupon_amount_minor IS NULL) AND (coupon_payments IS NULL) AND (trial_until IS NOT NULL))))`)).toBe(true)
  })
})

