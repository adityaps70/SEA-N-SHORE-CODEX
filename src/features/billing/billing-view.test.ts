import { describe, expect, it } from 'vitest'
import { autoPaySetupLines, setupFor } from './checkout-messages'
import { buildPlanBillingView, formatBillingDate } from './billing-view'
import { noPaymentTrialOfferLabel } from './trial-copy'
import { TRIAL_MONTHS } from './plans'
import type { SubjectBilling } from './subscription-repository'
import { SUBJECT_PAYMENTS_LIMIT, type AccessRecord, type CheckoutRecord, type PaymentRecord } from './subscription-types'
import { testPrice } from './testing/memory-billing-store'

const NOW = new Date('2026-10-10T06:00:00.000Z')
const profileId = '33333333-3333-4333-8333-333333333333'
const prices = [testPrice(), testPrice({ id: 'y', interval: 'year', amountMinor: 100000 })]

function checkout(overrides: Partial<CheckoutRecord> = {}): CheckoutRecord {
  return {
    id: 'c1', subject: { kind: 'profile', profileId }, createdBy: profileId, planCode: 'creator_pro', planPriceId: prices[0]!.id,
    interval: 'month', amountMinor: 10000, currency: 'INR', environment: 'sandbox', providerSubscriptionId: 'snss_c1', cfSubscriptionId: null,
    sessionId: null, status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi', startsAt: null, couponFreeUntil: null, nextChargeAt: '2026-11-01T06:00:00.000Z',
    paidThroughAt: '2026-11-01T06:00:00.000Z', replacesCheckoutId: null, failureReason: null, lastCheckedAt: null, lastStatusEventAt: null,
    activatedAt: '2026-10-01T06:00:00.000Z', cancelledAt: null, createdAt: '2026-10-01T06:00:00.000Z', updatedAt: '2026-10-01T06:00:00.000Z',
    ...overrides,
  }
}

function access(overrides: Partial<AccessRecord> = {}): AccessRecord {
  return {
    id: 'a1', subject: { kind: 'profile', profileId }, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree',
    providerSubscriptionId: 'snss_c1', periodStartedAt: '2026-10-01T06:00:00.000Z', periodEndsAt: '2026-11-04T06:00:00.000Z',
    cancelAtPeriodEnd: false, createdAt: '2026-10-01T06:00:00.000Z', updatedAt: '2026-10-01T06:00:00.000Z',
    ...overrides,
  }
}

function billing(overrides: Partial<SubjectBilling> = {}): SubjectBilling {
  return { access: null, accessIsCurrent: false, checkout: null, pendingCheckout: null, payments: [], trial: null, ...overrides }
}

function view(input: Partial<SubjectBilling>, configured = true) {
  return buildPlanBillingView({ plan: 'creator_pro', billing: billing(input), prices, configured, now: NOW })
}

describe('billing page view', () => {
  it('offers monthly or yearly with the real saving when there is no plan', () => {
    const free = view({})
    expect(free).toMatchObject({
      state: 'free',
      statusLabel: 'Free plan',
      prices: { month: { amountMinor: 10000 }, year: { amountMinor: 100000 } },
      yearlySavingLabel: 'Save ₹200 a year — 2 months free',
      actions: { choosePlan: true, cancelAutoRenew: false },
      configured: true,
    })
    expect(view({}, false).configured).toBe(false)
  })

  it('offers the free trial only to a subject that never had one and has no plan', () => {
    expect(view({}).trial).toEqual({ months: 3, canStart: true, endsOn: null, daysLeft: null, offer: { kind: 'no_payment' } })
    const used = view({ trial: { id: 't1', subject: { kind: 'profile', profileId }, planCode: 'creator_pro', startedBy: profileId, startedAt: '2026-01-01T00:00:00.000Z', endsAt: '2026-04-01T00:00:00.000Z', endedAt: '2026-04-01T00:00:00.000Z', endedReason: 'expired', extendedBy: null, extendedAt: null, reminder7dSentAt: null, reminder1dSentAt: null, terms: 'no_payment', checkoutId: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-04-01T00:00:00.000Z' } })
    expect(used.trial.canStart).toBe(false)
    expect(view({ access: access(), accessIsCurrent: true, checkout: checkout() }).trial.canStart).toBe(false)
  })

  it('shows a running trial with the days left, the end date and a first charge on that day', () => {
    const trialing = view({ access: access({ status: 'trialing', billingProvider: 'trial', providerSubscriptionId: 'trial_t1', periodEndsAt: '2026-10-17T06:00:00.000Z' }), accessIsCurrent: true })
    expect(trialing).toMatchObject({
      state: 'trialing',
      statusLabel: 'Free trial — 7 days left',
      trial: { months: 3, canStart: false, endsOn: formatBillingDate('2026-10-17T06:00:00.000Z'), daysLeft: 7 },
      current: { priceLabel: 'Free trial', autoRenew: false, accessUntil: formatBillingDate('2026-10-17T06:00:00.000Z') },
      actions: { choosePlan: true, chooseStartsOn: formatBillingDate('2026-10-17T06:00:00.000Z'), cancelAutoRenew: false },
    })
    expect(trialing.statusHelp).toContain('the first payment is taken on the day the trial ends, not before')
    expect(trialing.statusHelp).toContain('locked, not deleted')
    expect(view({ access: access({ status: 'trialing', billingProvider: 'trial', periodEndsAt: '2026-10-11T00:00:00.000Z' }), accessIsCurrent: true }).statusLabel).toBe('Free trial — 1 day left')
  })

  it('heads the panel with the plan the account is really on, and offers the trial from TRIAL_MONTHS (Round H, H7)', () => {
    const free = view({})
    expect(free.headline).toBe('Free plan')
    expect(free.trialOffer).toBe('Try Creator Pro free for 3 months. No payment details needed.')
    const trialing = view({ access: access({ status: 'trialing', billingProvider: 'trial', providerSubscriptionId: 'trial_t1', periodEndsAt: '2026-10-17T06:00:00.000Z' }), accessIsCurrent: true })
    expect(trialing.headline).toBe(`Creator Pro · Free trial until ${formatBillingDate('2026-10-17T06:00:00.000Z')}`)
    expect(trialing.trialOffer).toBeNull()
    const active = view({ access: access(), accessIsCurrent: true, checkout: checkout() })
    expect(active.headline).toBe('Creator Pro')
    const organization = buildPlanBillingView({ plan: 'organization_pro', billing: billing({}), prices, configured: true, now: NOW })
    expect(organization.trialOffer).toBe(`Try Organization Pro free for ${TRIAL_MONTHS.organization_pro} months. No payment details needed.`)
    expect(noPaymentTrialOfferLabel('creator_pro')).toContain(`${TRIAL_MONTHS.creator_pro} months`)
  })

  it('lists every interval that has a price, including half-yearly', () => {
    const organization = buildPlanBillingView({ plan: 'organization_pro', billing: billing({}), prices: [testPrice({ id: 'om', planCode: 'organization_pro', amountMinor: 199900 }), testPrice({ id: 'oh', planCode: 'organization_pro', interval: 'half_year', amountMinor: 1000000 })], configured: true, now: NOW })
    expect(organization.prices).toEqual({ month: { id: 'om', amountMinor: 199900 }, half_year: { id: 'oh', amountMinor: 1000000 }, year: null })
    expect(organization.trial.months).toBe(2)
  })

  it('says when a previous plan ended', () => {
    const ended = view({ access: access({ status: 'expired', periodEndsAt: '2026-10-05T06:00:00.000Z' }), accessIsCurrent: false, checkout: checkout() })
    expect(ended.state).toBe('free')
    expect(ended.statusHelp).toBe(`Your Creator Pro plan ended on ${formatBillingDate('2026-10-05T06:00:00.000Z')}.`)
  })

  it('shows an active monthly plan with price, next payment, method, cancel and switch to yearly', () => {
    const active = view({ access: access(), accessIsCurrent: true, checkout: checkout() })
    expect(active).toMatchObject({
      state: 'active',
      statusLabel: 'Active — renews automatically',
      current: { priceLabel: '₹100 per month', renewsOn: formatBillingDate('2026-11-01T06:00:00.000Z'), paymentMethod: 'UPI AutoPay', autoRenew: true, paidThrough: formatBillingDate('2026-11-01T06:00:00.000Z') },
      actions: { cancelAutoRenew: true, switchToYearly: true, choosePlan: false, chooseStartsOn: formatBillingDate('2026-11-01T06:00:00.000Z') },
    })
    expect(active.statusHelp).toContain('The next payment of ₹100 is taken automatically on')
    const yearlyPlan = view({ access: access(), accessIsCurrent: true, checkout: checkout({ interval: 'year', amountMinor: 100000 }) })
    expect(yearlyPlan.actions.switchToYearly).toBe(false)
    expect(yearlyPlan.current?.priceLabel).toBe('₹1,000 per year')
  })

  it('owner 31 Dec: a paid-up plan offers "Use a different payment method" (starting when the paid period ends), not before the first payment or while coupon discounts run', () => {
    const active = view({ access: access(), accessIsCurrent: true, checkout: checkout() })
    expect(active.actions).toMatchObject({ updatePaymentMethod: true, chooseStartsOn: formatBillingDate('2026-11-01T06:00:00.000Z') })
    expect(view({ access: access(), accessIsCurrent: true, checkout: checkout({ paidThroughAt: null, nextChargeAt: '2026-10-12T06:00:00.000Z' }) }).actions.updatePaymentMethod).toBe(false)
    const coupon = view({ access: access(), accessIsCurrent: true, checkout: checkout({ chargeMode: 'merchant', couponAmountMinor: 8000, couponPayments: 3 }), paidCycles: 1 })
    expect(coupon.actions.updatePaymentMethod).toBe(false)
  })

  it('owner 31 Dec, rule 4: a new payment method set aside because the earlier payment went through: the billing page says so, word for word', () => {
    const setAside = checkout({ id: 'c2', providerSubscriptionId: 'snss_c2', status: 'replaced', providerStatus: 'CANCELLED', activatedAt: null, replacesCheckoutId: 'c1', paidThroughAt: null, createdAt: '2026-10-09T06:00:00.000Z' })
    const shown = view({ access: access(), accessIsCurrent: true, checkout: checkout(), pendingCheckout: setAside })
    expect(shown.earlierPaymentNotice).toEqual({
      checkoutId: 'c2',
      message: 'Your earlier payment went through, so your plan continues and you were not charged again. You can change your payment method now; the new one will start when this period ends.',
    })
    expect(shown).toMatchObject({ state: 'active', pending: null })
    // Not for a mandate replaced the usual way, nor for an unfinished setup.
    expect(view({ access: access(), accessIsCurrent: true, checkout: checkout(), pendingCheckout: { ...setAside, activatedAt: '2026-10-09T07:00:00.000Z' } }).earlierPaymentNotice).toBeUndefined()
    expect(view({ access: access(), accessIsCurrent: true, checkout: checkout(), pendingCheckout: { ...setAside, status: 'created' } }).earlierPaymentNotice).toBeUndefined()
  })

  it('explains the first payment is still to come right after approval', () => {
    const first = view({ access: access({ periodEndsAt: '2026-10-15T06:00:00.000Z' }), accessIsCurrent: true, checkout: checkout({ paidThroughAt: null, nextChargeAt: '2026-10-12T06:00:00.000Z' }) })
    expect(first.state).toBe('active')
    expect(first.statusHelp).toContain('The first payment of ₹100 is taken on')
    expect(first.current?.paidThrough).toBeNull()
  })

  it('explains a failed renewal and the grace period in plain words', () => {
    const pastDue = view({ access: access({ status: 'past_due', periodEndsAt: '2026-11-04T06:00:00.000Z' }), accessIsCurrent: true, checkout: checkout({ status: 'on_hold' }) })
    expect(pastDue).toMatchObject({ state: 'past_due', statusLabel: 'Payment didn’t go through', actions: { updatePaymentMethod: true, cancelAutoRenew: true } })
    expect(pastDue.statusHelp).toContain(`Your plan stays active until ${formatBillingDate('2026-11-04T06:00:00.000Z')}`)
  })

  it('shows auto-renew off with the last day and a way to turn it back on', () => {
    const cancelling = view({ access: access({ cancelAtPeriodEnd: true, periodEndsAt: '2026-11-01T06:00:00.000Z' }), accessIsCurrent: true, checkout: checkout({ status: 'cancelled' }) })
    expect(cancelling).toMatchObject({ state: 'cancelling', statusLabel: 'Auto-renew is off', actions: { resumeAutoRenew: true, cancelAutoRenew: false }, current: { autoRenew: false } })
    expect(cancelling.statusHelp).toContain('Nothing more will be charged')
  })

  it('shows a plan the team gave, with auto-renew starting after it', () => {
    const manual = view({ access: access({ billingProvider: null, providerSubscriptionId: null, periodEndsAt: '2026-12-31T00:00:00.000Z' }), accessIsCurrent: true })
    expect(manual).toMatchObject({ state: 'manual', actions: { choosePlan: true, chooseStartsOn: formatBillingDate('2026-12-31T00:00:00.000Z'), cancelAutoRenew: false } })
    const forever = view({ access: access({ billingProvider: null, providerSubscriptionId: null, periodEndsAt: null }), accessIsCurrent: true })
    expect(forever.actions.choosePlan).toBe(false)
  })

  it('shows a Founding Member lifetime plan as paid once, not as given by the team', () => {
    const lifetime = view({ access: access({ billingProvider: 'lifetime', providerSubscriptionId: 'pln_' + '0'.repeat(32), periodEndsAt: null }), accessIsCurrent: true })
    expect(lifetime).toMatchObject({ state: 'manual', statusLabel: 'Active — Founding Member, for life', actions: { choosePlan: false, cancelAutoRenew: false } })
    expect(lifetime.statusHelp).toBe('Paid once as a Founding Member. There are no renewals and no further payments for this plan.')
    expect(lifetime.statusLabel).not.toContain('given by the Sea N Shore team')
    const team = view({ access: access({ billingProvider: null, providerSubscriptionId: null, periodEndsAt: null }), accessIsCurrent: true })
    expect(team.statusLabel).toBe('Active — given by the Sea N Shore team')
  })

  it('shows a mandate waiting for the bank', () => {
    // A setup started before the first charge date fix (31 Dec): nothing is known before approval (next_charge_at null).
    const waiting = view({ pendingCheckout: checkout({ id: 'c2', status: 'pending_approval', interval: 'year', amountMinor: 100000, paidThroughAt: null, nextChargeAt: null }) })
    expect(waiting.pending).toEqual({
      checkoutId: 'c2', status: 'pending_approval', interval: 'year', priceLabel: '₹1,000 per year', startsAt: null, firstCharge: null,
      // Owner (7 Dec): charged straight away, so no ₹1 check; the limit is the yearly price.
      setup: { notice: { amountLabel: '₹1,000', on: null, limitLabel: '₹1,000', per: 'per year' }, authorization: false },
    })
  })

  it('a plain purchase started after the first charge date fix shows "on or after" its date, with the ₹1 check (owner 31 Dec)', () => {
    const waiting = view({ pendingCheckout: checkout({ id: 'c4', status: 'pending_approval', interval: 'year', amountMinor: 100000, paidThroughAt: null, nextChargeAt: '2027-01-02T06:15:00.000Z' }) })
    const notice = { amountLabel: '₹1,000', on: '2 Jan 2027', onOrAfter: true, limitLabel: '₹1,000', per: 'per year' }
    expect(waiting.pending).toMatchObject({ checkoutId: 'c4', startsAt: null, firstCharge: notice, setup: { notice, authorization: true } })
    expect(autoPaySetupLines(notice, true)).toEqual([
      'Cashfree takes ₹1 now to check your auto-pay. It’s refunded in 3–5 working days.',
      'Your UPI app will show an auto-pay limit of up to ₹1,000 per year. That’s the most that can ever be taken, not a charge.',
      'Your first payment of ₹1,000 will be taken on or after 2 Jan 2027.',
      'Paying from a bank account? There’s no ₹1 check. Your bank takes a few working days to approve the auto-pay. We’ll email you once it’s approved, and your first payment is taken after that.',
    ])
    // Once approved, the page shows Cashfree's own date (next_schedule_date, stored as next_charge_at) as the next payment.
    const approved = view({ access: access({ periodEndsAt: '2027-01-08T06:00:00.000Z' }), accessIsCurrent: true, checkout: checkout({ interval: 'year', amountMinor: 100000, paidThroughAt: null, nextChargeAt: '2027-01-05T00:00:00.000Z' }) })
    expect(approved.current?.renewsOn).toBe('5 Jan 2027')
  })

  it('offers a plan bought with no current plan with its earliest first payment day, before anything is set up (owner 31 Dec)', () => {
    // NOW is 11:30 IST: T+1. The admin-only test price and every other choice keep their own wording.
    expect(view({}).actions.plainFirstChargeOn).toBe(formatBillingDate(new Date(NOW.getTime() + 86_400_000).toISOString()))
    expect(setupFor({ amount: 99900, interval: 'year', startsOn: null, plainFirstChargeOn: '2 Oct 2026' })).toEqual({
      notice: { amountLabel: '₹999', on: '2 Oct 2026', onOrAfter: true, limitLabel: '₹999', per: 'per year' }, authorization: true,
    })
    expect(setupFor({ amount: 99900, interval: 'year', startsOn: null })).toEqual({ notice: { amountLabel: '₹999', on: null, limitLabel: '₹999', per: 'per year' }, authorization: false })
  })

  it('gives an unfinished setup with a scheduled first charge its amount and date, for the ₹1 notice (owner 30 Nov)', () => {
    const scheduled = view({ pendingCheckout: checkout({ id: 'c3', status: 'created', interval: 'year', amountMinor: 99900, paidThroughAt: null, startsAt: '2027-01-31T18:30:00.000Z' }) })
    expect(scheduled.pending).toMatchObject({ checkoutId: 'c3', status: 'created', startsAt: '1 Feb 2027', firstCharge: { amountLabel: '₹999', on: '1 Feb 2027' } })
    expect(scheduled.pending?.setup).toEqual({ notice: { amountLabel: '₹999', on: '1 Feb 2027', limitLabel: '₹999', per: 'per year' }, authorization: true })
  })

  it('lists billing history with plain statuses and periods', () => {
    const payment: PaymentRecord = {
      id: 'p1', checkoutId: 'c1', subject: { kind: 'profile', profileId }, providerPaymentId: 'x', cfPaymentId: '1', paymentType: 'CHARGE',
      amountMinor: 10000, currency: 'INR', status: 'success', rawStatus: 'SUCCESS', failureReason: null,
      periodStart: '2026-10-01T06:00:00.000Z', periodEnd: '2026-11-01T06:00:00.000Z', scheduledFor: null, paidAt: '2026-10-01T06:00:00.000Z',
      createdAt: '2026-10-01T06:00:00.000Z', updatedAt: '2026-10-01T06:00:00.000Z',
    }
    const rows = view({ access: access(), accessIsCurrent: true, checkout: checkout(), payments: [payment, { ...payment, id: 'p2', status: 'failed', periodStart: null, periodEnd: null }] }).history
    expect(rows[0]).toEqual({ id: 'p1', date: formatBillingDate(payment.paidAt), description: `Creator Pro · monthly · ${formatBillingDate(payment.periodStart)} – ${formatBillingDate(payment.periodEnd)}`, amount: '₹100', status: 'Paid', tone: 'success' })
    expect(rows[1]).toMatchObject({ status: 'Failed — not charged', tone: 'failed' })
  })

  it('shows a payment stored with its request date on its due date (owner 16 Dec), and keeps every other date', () => {
    const payment: PaymentRecord = {
      id: 'old', checkoutId: 'c1', subject: { kind: 'profile', profileId }, providerPaymentId: 'x', cfPaymentId: '1', paymentType: 'CHARGE',
      amountMinor: 10000, currency: 'INR', status: 'success', rawStatus: 'SUCCESS', failureReason: null,
      // Stored before the fix: paid_at (and the period) from the request (23:30 IST, 8 Oct); due at 00:00 IST, 10 Oct.
      periodStart: '2026-10-08T18:00:00.000Z', periodEnd: '2026-11-08T18:00:00.000Z', scheduledFor: '2026-10-09T18:30:00.000Z', paidAt: '2026-10-08T18:00:00.000Z',
      createdAt: '2026-10-08T18:00:00.000Z', updatedAt: '2026-10-08T18:00:00.000Z',
    }
    const rows = view({ access: access(), accessIsCurrent: true, checkout: checkout(), payments: [
      payment,
      // Dated by the debit (after the fix), hours after its due time.
      { ...payment, id: 'new', scheduledFor: '2026-10-09T18:30:00.000Z', paidAt: '2026-10-10T05:00:00.000Z' },
      // Not taken: its due date, as before.
      { ...payment, id: 'failed', status: 'failed', paidAt: null, scheduledFor: '2026-10-11T00:30:00.000Z', periodStart: null, periodEnd: null },
      // The mandate approval keeps its own date.
      { ...payment, id: 'auth', paymentType: 'AUTH', amountMinor: 100, scheduledFor: '2026-10-12T00:30:00.000Z', periodStart: null, periodEnd: null },
    ] }).history
    expect(rows.map((row) => [row.id, row.date])).toEqual([['old', '10 Oct 2026'], ['new', '10 Oct 2026'], ['failed', '11 Oct 2026'], ['auth', '8 Oct 2026']])
    // The stored period is what the old row granted; it is shown as stored.
    expect(rows[0]!.description).toBe('Creator Pro · monthly · 8 Oct 2026 – 8 Nov 2026')
  })
})

describe('billing page view, Plan coupons Part B (owner 1 Dec)', () => {
  // 20% off ₹100 a month for the first 3 payments, charged by Sea N Shore.
  const discounted = (overrides: Partial<CheckoutRecord> = {}) => checkout({ chargeMode: 'merchant', couponAmountMinor: 8000, couponPayments: 3, ...overrides })
  const paid = (n: number, amountMinor: number): PaymentRecord => ({
    id: `p${n}`, checkoutId: 'c1', subject: { kind: 'profile', profileId }, providerPaymentId: `x${n}`, cfPaymentId: `${n}`, paymentType: 'CHARGE',
    amountMinor, currency: 'INR', status: 'success', rawStatus: 'SUCCESS', failureReason: null,
    periodStart: '2026-10-01T06:00:00.000Z', periodEnd: '2026-11-01T06:00:00.000Z', scheduledFor: null, paidAt: '2026-10-01T06:00:00.000Z',
    createdAt: '2026-10-01T06:00:00.000Z', updatedAt: '2026-10-01T06:00:00.000Z',
  })
  const on = formatBillingDate('2026-11-01T06:00:00.000Z')

  it('shows the next payment’s discounted amount and date, and how many discounted payments are left', () => {
    const active = view({ access: access(), accessIsCurrent: true, checkout: discounted(), paidCycles: 1, payments: [paid(1, 8000)] })
    expect(active.state).toBe('active')
    expect(active.current).toMatchObject({
      priceLabel: '₹80 per month for 2 payments, then ₹100 per month',
      renewsOn: on,
      discount: { nextPayment: `₹80 on ${on}`, progress: '2 of 3 discounted payments left, then ₹100 per month' },
    })
    expect(active.statusHelp).toBe(`Paid until ${on}. The next payment of ₹80 is taken automatically on ${on}. 2 of 3 discounted payments left, then ₹100 per month. We email you before each discounted payment.`)
    // The history shows the amount actually charged.
    expect(active.history[0]).toMatchObject({ amount: '₹80', status: 'Paid' })

    const last = view({ access: access(), accessIsCurrent: true, checkout: discounted(), paidCycles: 2 })
    expect(last.current).toMatchObject({ priceLabel: '₹80 per month for 1 more payment, then ₹100 per month', discount: { progress: '1 of 3 discounted payments left, then ₹100 per month' } })
  })

  it('counts the payments from the history when the repository did not, and before the first payment says the first is discounted', () => {
    const counted = view({ access: access(), accessIsCurrent: true, checkout: discounted(), payments: [paid(1, 8000), paid(2, 8000), { ...paid(3, 8000), status: 'failed' }] })
    expect(counted.current?.discount?.progress).toBe('1 of 3 discounted payments left, then ₹100 per month')
    const first = view({ access: access(), accessIsCurrent: true, checkout: discounted({ paidThroughAt: null }), paidCycles: 0 })
    expect(first.statusHelp).toContain('The first payment of ₹80 is taken on')
    expect(first.statusHelp).toContain('3 of 3 discounted payments left')
  })

  it('goes back to the normal display once the discount is over', () => {
    const over = view({ access: access(), accessIsCurrent: true, checkout: discounted(), paidCycles: 3 })
    const plain = view({ access: access(), accessIsCurrent: true, checkout: checkout() })
    expect(over.current?.discount).toBeNull()
    expect(over.current?.priceLabel).toBe(plain.current?.priceLabel)
    expect(over.statusHelp).toBe(plain.statusHelp)
    // An auto checkout never shows any of it.
    expect(plain.current).not.toHaveProperty('discount')
  })

  it('Round 2 live test (finding #1): shows the day the charge is really taken, at least a day after it falls due', () => {
    // Due today: the app raises it for tomorrow (UPI pre-debit notice), and the page says tomorrow.
    const dueToday = discounted({ nextChargeAt: NOW.toISOString(), paidThroughAt: NOW.toISOString() })
    const tomorrow = formatBillingDate(new Date(NOW.getTime() + 26 * 3600_000).toISOString())
    expect(tomorrow).not.toBe(formatBillingDate(NOW.toISOString()))
    const before = view({ access: access(), accessIsCurrent: true, checkout: dueToday, paidCycles: 1 })
    expect(before.current).toMatchObject({ renewsOn: tomorrow, discount: { nextPayment: `₹80 on ${tomorrow}` } })

    // Once raised at Cashfree, the charge's own date; a raise that did not go through yet does not count.
    const charge = (rawStatus: string): PaymentRecord => ({
      ...paid(2, 8000), id: `charge-${rawStatus}`, cfPaymentId: rawStatus === 'PENDING' ? '88' : null, status: 'pending', rawStatus, paidAt: null,
      periodStart: null, periodEnd: null, scheduledFor: '2026-10-12T09:00:00.000Z', createdAt: NOW.toISOString(),
    })
    const raised = view({ access: access(), accessIsCurrent: true, checkout: dueToday, paidCycles: 1, payments: [charge('PENDING')] })
    expect(raised.current?.renewsOn).toBe(formatBillingDate('2026-10-12T09:00:00.000Z'))
    const refused = view({ access: access(), accessIsCurrent: true, checkout: dueToday, paidCycles: 1, payments: [charge('RAISE_ERROR')] })
    expect(refused.current?.renewsOn).toBe(tomorrow)

    // Due later than that: unchanged. A mandate Cashfree charges by itself: unchanged.
    expect(view({ access: access(), accessIsCurrent: true, checkout: discounted(), paidCycles: 1 }).current?.renewsOn).toBe(on)
    const auto = view({ access: access(), accessIsCurrent: true, checkout: checkout({ nextChargeAt: NOW.toISOString(), paidThroughAt: NOW.toISOString() }) })
    expect(auto.current?.renewsOn).toBe(formatBillingDate(NOW.toISOString()))
  })

  it('live Cashfree test (Dec): a daily plan past its paid-through date, before the next debit, still shows that date in "Paid until"', () => {
    // An admin-only ₹10-a-day test price with 50% off: payment 1 paid through 10 Oct 05:00 (an hour ago); payment 2 raised
    // at Cashfree for the next day.
    const daily = discounted({
      interval: 'day', amountMinor: 1000, couponAmountMinor: 500, couponPayments: 2, adminTest: true,
      paidThroughAt: '2026-10-10T05:00:00.000Z', nextChargeAt: '2026-10-10T05:00:00.000Z',
    })
    const raised: PaymentRecord = {
      ...paid(2, 500), id: 'raised-2', cfPaymentId: '88', status: 'pending', rawStatus: 'PENDING', paidAt: null, periodStart: null, periodEnd: null,
      scheduledFor: '2026-10-11T07:00:00.000Z', createdAt: NOW.toISOString(),
    }
    const paidOn = formatBillingDate('2026-10-10T05:00:00.000Z')
    const state = view({ access: access({ periodEndsAt: '2026-10-13T05:00:00.000Z' }), accessIsCurrent: true, checkout: daily, paidCycles: 1, payments: [paid(1, 500), raised] })
    expect(state.state).toBe('active')
    expect(state.current).toMatchObject({ paidUntil: paidOn, renewsOn: formatBillingDate('2026-10-11T07:00:00.000Z'), autoRenew: true })
    // The status line and the "Paid until" box say the same date.
    expect(state.statusHelp).toContain(`Paid until ${paidOn}.`)
    // Unchanged: nothing paid is still ahead, so turning auto-renew off now ends the plan now (the cancel button says so).
    expect(state.current?.paidThrough).toBeNull()

    // Before the first payment: no date ("First payment pending").
    const first = view({ access: access(), accessIsCurrent: true, checkout: discounted({ interval: 'day', amountMinor: 1000, couponAmountMinor: 500, couponPayments: 2, paidThroughAt: null }), paidCycles: 0 })
    expect(first.current).toMatchObject({ paidUntil: null, paidThrough: null })
    // A paid-through date still ahead: both, as before.
    const ahead = view({ access: access(), accessIsCurrent: true, checkout: discounted(), paidCycles: 1 })
    expect(ahead.current).toMatchObject({ paidUntil: on, paidThrough: on })
    // Auto-renew off: the plan's last day is unchanged.
    const cancelling = view({ access: access({ cancelAtPeriodEnd: true, periodEndsAt: '2026-11-01T06:00:00.000Z' }), accessIsCurrent: true, checkout: discounted({ status: 'cancelled' }), paidCycles: 1 })
    expect(cancelling.current).toMatchObject({ accessUntil: on, paidThrough: on, paidUntil: on })
  })

  it('shows "Paid until" only once a payment was taken on this mandate, not for a free-time coupon, a later start or a trial’s end', () => {
    // A free-month coupon (Part A): paid-through is the end of the free time, nothing has been charged yet.
    const freeUntil = '2026-12-10T06:00:00.000Z'
    const coupon = view({ access: access({ periodEndsAt: '2026-12-13T06:00:00.000Z' }), accessIsCurrent: true, checkout: checkout({ couponFreeUntil: freeUntil, startsAt: freeUntil, paidThroughAt: freeUntil, nextChargeAt: freeUntil }) })
    expect(coupon.state).toBe('active')
    expect(coupon.current).toMatchObject({ paidUntil: null, paidThrough: formatBillingDate(freeUntil) })
    // A plan starting at the end of the current one: same.
    const later = view({ access: access(), accessIsCurrent: true, checkout: checkout({ startsAt: '2026-11-01T06:00:00.000Z' }) })
    expect(later.current?.paidUntil).toBeNull()
    // Just after a trial ended, before its first payment is taken: paid-through has passed and nothing was charged.
    const afterTrial = view({ access: access({ periodEndsAt: '2026-10-13T05:00:00.000Z' }), accessIsCurrent: true, checkout: checkout({ trialUntil: '2026-10-10T05:00:00.000Z', paidThroughAt: '2026-10-10T05:00:00.000Z', nextChargeAt: '2026-10-10T05:00:00.000Z' }) })
    expect(afterTrial.current).toMatchObject({ paidUntil: null, paidThrough: null })

    // Once a payment on this mandate succeeded (from the payments shown), the date; a payment on another mandate does not count.
    const taken: PaymentRecord = {
      id: 'p1', checkoutId: 'c1', subject: { kind: 'profile', profileId }, providerPaymentId: 'x', cfPaymentId: '1', paymentType: 'CHARGE',
      amountMinor: 10000, currency: 'INR', status: 'success', rawStatus: 'SUCCESS', failureReason: null,
      periodStart: '2026-10-01T06:00:00.000Z', periodEnd: '2026-11-01T06:00:00.000Z', scheduledFor: null, paidAt: '2026-10-01T06:00:00.000Z',
      createdAt: '2026-10-01T06:00:00.000Z', updatedAt: '2026-10-01T06:00:00.000Z',
    }
    const paidPlan = view({ access: access(), accessIsCurrent: true, checkout: checkout(), payments: [taken] })
    expect(paidPlan.current?.paidUntil).toBe(formatBillingDate('2026-11-01T06:00:00.000Z'))
    const otherMandate = view({ access: access(), accessIsCurrent: true, checkout: checkout(), payments: [{ ...taken, checkoutId: 'c0' }, { ...taken, id: 'p2', status: 'failed' }] })
    expect(otherMandate.current?.paidUntil).toBeNull()
  })

  it('a full payments list (the repository’s limit) without a success still shows the date: an older payment may be left out', () => {
    // A long-standing monthly member: the newest SUBJECT_PAYMENTS_LIMIT rows are all failed retries or other mandates'.
    const row = (n: number): PaymentRecord => ({
      id: `p${n}`, checkoutId: n % 2 ? 'c1' : 'c0', subject: { kind: 'profile', profileId }, providerPaymentId: `x${n}`, cfPaymentId: `${n}`, paymentType: 'CHARGE',
      amountMinor: 10000, currency: 'INR', status: n % 2 ? 'failed' : 'success', rawStatus: n % 2 ? 'FAILED' : 'SUCCESS', failureReason: null,
      periodStart: null, periodEnd: null, scheduledFor: null, paidAt: null, createdAt: '2026-10-01T06:00:00.000Z', updatedAt: '2026-10-01T06:00:00.000Z',
    })
    const full = Array.from({ length: SUBJECT_PAYMENTS_LIMIT }, (_, n) => row(n))
    expect(full.some((payment) => payment.checkoutId === 'c1' && payment.status === 'success')).toBe(false)
    const longStanding = view({ access: access(), accessIsCurrent: true, checkout: checkout(), payments: full })
    expect(longStanding.current?.paidUntil).toBe(formatBillingDate('2026-11-01T06:00:00.000Z'))
    // One row short of the limit is the whole history: nothing taken on this mandate, so no date.
    const whole = view({ access: access(), accessIsCurrent: true, checkout: checkout(), payments: full.slice(1) })
    expect(whole.current?.paidUntil).toBeNull()
    // The repository's exact count (a 'merchant' mandate) wins over the list.
    const counted = view({ access: access(), accessIsCurrent: true, checkout: checkout({ chargeMode: 'merchant', couponAmountMinor: 8000, couponPayments: 3 }), paidCycles: 0, payments: full })
    expect(counted.current?.paidUntil).toBeNull()
  })

  it('says the discounted amount on a failed payment, and while a discounted setup is pending', () => {
    const pastDue = view({ access: access({ status: 'past_due' }), accessIsCurrent: true, checkout: discounted(), paidCycles: 1 })
    expect(pastDue.statusHelp).toContain('We couldn’t take your ₹80 payment.')
    expect(pastDue.statusHelp).not.toContain('retries automatically')
    // Owner (2 Dec): one automatic retry about a day later, while the plan is in its grace period.
    expect(pastDue.statusHelp).toContain('We’ll try once more in about a day')
    const uuid = '0f7e5b1c-1111-4111-8111-111111111111'
    const retry = (status: PaymentRecord['status']): PaymentRecord => ({
      ...paid(9, 8000), id: `retry-${status}`, checkoutId: uuid, providerPaymentId: `sc${uuid.replace(/-/g, '')}2r`, status, paidAt: null,
      scheduledFor: '2026-10-12T06:00:00.000Z', createdAt: '2026-10-11T06:00:00.000Z',
    })
    const withRetry = (status: PaymentRecord['status']) => view({ access: access({ status: 'past_due' }), accessIsCurrent: true, checkout: discounted({ id: uuid }), paidCycles: 1, payments: [retry(status)] })
    expect(withRetry('pending').statusHelp).toContain(`We’ll try once more on ${formatBillingDate('2026-10-12T06:00:00.000Z')}`)
    expect(withRetry('failed').statusHelp).toContain('and the second try didn’t go through either')
    expect(withRetry('failed').statusHelp).toContain('set up a different payment method')
    const pending = view({ pendingCheckout: discounted({ status: 'created', activatedAt: null, paidThroughAt: null, nextChargeAt: null }) })
    expect(pending.pending).toMatchObject({ priceLabel: '₹80 per month for 3 payments, then ₹100 per month', firstCharge: { amountLabel: '₹80', on: null, discounted: true } })
    // Owner (7 Dec): the "Auto-pay setup not finished" panel shows the same three lines as the checkout.
    expect(pending.pending?.setup).toEqual({
      notice: { amountLabel: '₹80', on: null, discounted: true, discountPayments: 3, limitLabel: '₹100', per: 'per month' }, authorization: true,
    })
    expect(autoPaySetupLines(pending.pending!.setup.notice, pending.pending!.setup.authorization)).toEqual([
      'Cashfree takes ₹1 now to check your auto-pay. It’s refunded in 3–5 working days.',
      'Your UPI app will show up to ₹100 per month (the full price). We only take ₹80 for the first 3 payments and email you before each one.',
      'Your first real payment of ₹80 is taken about a day after you approve auto-pay.',
      'Paying from a bank account? There’s no ₹1 check. Your bank takes a few working days to approve the auto-pay. We’ll email you once it’s approved, and your first payment is taken after that.',
    ])
  })
})

describe('auto-pay free trials on the billing page (PR 4)', () => {
  // 9 Jan 2027, 10:00 IST: after the switch date.
  const AFTER = new Date('2027-01-09T04:30:00.000Z')
  const TRIAL_UNTIL = '2027-02-09T04:30:00.000Z'

  function at(now: Date, input: Partial<SubjectBilling>, offer?: Parameters<typeof buildPlanBillingView>[0]['offer'], plan: 'creator_pro' | 'organization_pro' = 'creator_pro') {
    return buildPlanBillingView({ plan, billing: billing(input), prices, configured: true, now, ...(offer !== undefined ? { offer } : {}) })
  }

  it("offers the auto-pay trial ('mandate') with the free-until date it would fix now, its cancel-by day and the button label", () => {
    const free = at(AFTER, {}, { kind: 'mandate', endsAt: new Date(TRIAL_UNTIL) })
    expect(free.trial).toMatchObject({ canStart: true, offer: { kind: 'mandate', freeUntil: '9 Feb 2027', cancelBy: '7 Feb 2027', testDays: null, buttonLabel: 'Start your 1-month free trial' } })
    expect(free.trialOffer).toBe('Try Creator Pro free for 1 month. Auto-pay is set up at checkout; turn it off at least 2 days before the trial ends and you pay nothing.')
    expect(free.autoPayTrial).toBeNull()
    // The monthly price is the default after the trial; every interval stays on offer.
    expect(free.prices.month).toEqual({ id: prices[0]!.id, amountMinor: 10000 })
    expect(free.prices.year).toEqual({ id: 'y', amountMinor: 100000 })
  })

  it('words an early-access test trial in days', () => {
    const now = new Date('2026-12-14T04:30:00.000Z')
    const test = at(now, {}, { kind: 'mandate', endsAt: new Date('2026-12-21T04:30:00.000Z') })
    expect(test.trial.offer).toMatchObject({ kind: 'mandate', testDays: 7, buttonLabel: 'Start your 7-day free trial', freeUntil: '21 Dec 2026', cancelBy: '19 Dec 2026' })
    expect(test.trialOffer).toBe('Try Creator Pro free for 7 days. Auto-pay is set up at checkout; turn it off at least 2 days before the trial ends and you pay nothing.')
  })

  it("keeps today's no-payment offer ('no_payment') unchanged", () => {
    const free = at(NOW, {}, { kind: 'no_payment', endsAt: new Date('2027-01-10T06:00:00.000Z') })
    expect(free.trial).toMatchObject({ canStart: true, months: 3, offer: { kind: 'no_payment' } })
    expect(free.trialOffer).toBe('Try Creator Pro free for 3 months. No payment details needed.')
  })

  it("offers no trial ('none'): outside India with the neutral line (organizations: their part only), already used and plan current without one", () => {
    const outside = at(AFTER, {}, { kind: 'none', reason: 'outside_india' })
    expect(outside.trial).toMatchObject({ canStart: false, offer: { kind: 'none', reason: 'outside_india', note: 'Free trials are open to members who live in India or hold Indian nationality, and to organizations based in India.' } })
    expect(outside.trialOffer).toBeNull()
    expect(outside.actions.choosePlan).toBe(true)
    expect(at(AFTER, {}, { kind: 'none', reason: 'outside_india' }, 'organization_pro').trial.offer).toMatchObject({ note: 'Free trials are open to organizations based in India.' })
    expect(at(AFTER, {}, { kind: 'none', reason: 'already_used' }).trial.offer).toEqual({ kind: 'none', reason: 'already_used', note: null })
    expect(at(AFTER, {}, { kind: 'none', reason: 'plan_current' }).trialOffer).toBeNull()
  })

  it('without a loaded offer, uses the switch date: no-payment before 1 Jan 2027, auto-pay from it', () => {
    expect(at(new Date('2026-12-31T18:29:59.000Z'), {}).trial.offer).toEqual({ kind: 'no_payment' })
    expect(at(new Date('2026-12-31T18:30:00.000Z'), {}).trial.offer).toMatchObject({ kind: 'mandate', freeUntil: '1 Feb 2027', testDays: null })
  })

  function trialCheckout(overrides: Partial<CheckoutRecord> = {}) {
    return checkout({ amountMinor: 9900, trialUntil: TRIAL_UNTIL, startsAt: TRIAL_UNTIL, nextChargeAt: TRIAL_UNTIL, paidThroughAt: TRIAL_UNTIL, ...overrides })
  }

  it('shows a running auto-pay trial: free until, the price after it, the first charge and the cancel-by day', () => {
    const running = at(AFTER, { access: access({ periodEndsAt: '2027-02-12T04:30:00.000Z' }), accessIsCurrent: true, checkout: trialCheckout() }, { kind: 'none', reason: 'plan_current' })
    expect(running).toMatchObject({
      state: 'active',
      headline: 'Creator Pro · Free trial until 9 Feb 2027',
      statusLabel: 'Free trial — auto-pay on',
      statusHelp: 'Free trial until 9 Feb 2027. Then ₹99 per month, taken automatically on 9 Feb 2027. To pay nothing, turn off auto-renew by 7 Feb 2027.',
      autoPayTrial: { trialEndsOn: '9 Feb 2027', firstChargeOn: '9 Feb 2027', cancelBy: '7 Feb 2027', price: '₹99 per month', autoRenew: true, lateCancel: false },
      actions: { cancelAutoRenew: true, switchToYearly: false, choosePlan: false },
    })
    expect(running.autoPayTrial!.cancelConfirm).toBe('You won’t be charged. Pro stays on until 9 Feb 2027, then your account moves to the free plan.')
    // After the cancel-by day, turning it off may no longer stop the payment.
    const late = at(new Date('2027-02-08T04:30:00.000Z'), { access: access({ periodEndsAt: '2027-02-12T04:30:00.000Z' }), accessIsCurrent: true, checkout: trialCheckout() })
    expect(late.autoPayTrial!.cancelConfirm).toBe('The first payment on 9 Feb 2027 may still be taken, because it was already sent to your bank. Pro stays on until 9 Feb 2027.')
  })

  it('a free-time coupon after the trial moves the first charge and the cancel-by day, not the trial end', () => {
    const running = at(AFTER, { access: access(), accessIsCurrent: true, checkout: trialCheckout({ couponFreeUntil: '2027-03-09T04:30:00.000Z', nextChargeAt: '2027-03-09T04:30:00.000Z', paidThroughAt: '2027-03-09T04:30:00.000Z' }) })
    expect(running.statusHelp).toBe('Free trial until 9 Feb 2027. Then ₹99 per month, taken automatically on 9 Mar 2027. To pay nothing, turn off auto-renew by 7 Mar 2027.')
  })

  it('auto-renew turned off during the trial: not charged when turned off by the cancel-by day, may be charged after it', () => {
    const early = at(AFTER, { access: access({ cancelAtPeriodEnd: true, periodEndsAt: TRIAL_UNTIL }), accessIsCurrent: true, checkout: trialCheckout({ status: 'cancelled', cancelledAt: '2027-02-07T18:00:00.000Z' }) })
    expect(early).toMatchObject({
      state: 'cancelling',
      statusLabel: 'Auto-renew is off',
      statusHelp: 'Auto-renew is off. You won’t be charged. Pro stays on until 9 Feb 2027.',
      autoPayTrial: { autoRenew: false, lateCancel: false },
      actions: { cancelAutoRenew: false, resumeAutoRenew: true },
    })
    const late = at(new Date('2027-02-08T06:00:00.000Z'), { access: access({ cancelAtPeriodEnd: true, periodEndsAt: TRIAL_UNTIL }), accessIsCurrent: true, checkout: trialCheckout({ status: 'cancelled', cancelledAt: '2027-02-07T18:31:00.000Z' }) })
    expect(late.statusHelp).toBe('Auto-renew is off. The first payment on 9 Feb 2027 may still be taken, because it was already sent to your bank. Pro stays on until 9 Feb 2027.')
    expect(late.autoPayTrial).toMatchObject({ lateCancel: true })
  })

  it('once the first payment is due the plan shows as an ordinary auto-renewing plan', () => {
    const paid = at(new Date('2027-02-10T04:30:00.000Z'), { access: access(), accessIsCurrent: true, checkout: trialCheckout({ paidThroughAt: '2027-03-09T04:30:00.000Z', nextChargeAt: '2027-03-09T04:30:00.000Z' }) })
    expect(paid.autoPayTrial).toBeNull()
    expect(paid.statusLabel).toBe('Active — renews automatically')
  })
})
