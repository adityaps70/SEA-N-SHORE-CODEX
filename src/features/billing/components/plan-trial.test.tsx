import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  check: vi.fn(),
  cancel: vi.fn(),
  open: vi.fn(),
  refresh: vi.fn(),
  preview: vi.fn(),
  startTrial: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }))
vi.mock('../actions', () => ({
  startPlanCheckoutAction: mocks.start,
  checkPlanCheckoutAction: mocks.check,
  cancelAutoRenewAction: mocks.cancel,
  reopenPlanCheckoutAction: vi.fn(),
  restartPlanCheckoutAction: vi.fn(),
  previewPlanCouponAction: mocks.preview,
  startPlanTrialAction: mocks.startTrial,
}))
vi.mock('./subscription-sdk', () => ({ openSubscriptionCheckout: mocks.open }))

import { buildPlanBillingView } from '../billing-view'
import type { SubjectBilling } from '../subscription-repository'
import type { CheckoutRecord, PaymentRecord } from '../subscription-types'
import { testPrice } from '../testing/memory-billing-store'
import { PlanBillingPanel } from './plan-billing-panel'
import { PlanCheckout } from './plan-checkout'

const base = {
  target: { kind: 'personal' as const },
  planLabel: 'Creator Pro',
  prices: { month: 9900, half_year: null, year: 99900 },
  yearlySavingLabel: 'Save ₹189 a year',
  configured: true,
}
const TRIAL = { freeUntil: '9 Feb 2027', cancelBy: '7 Feb 2027', buttonLabel: 'Start your 1-month free trial' }
const AFTER = new Date('2027-01-09T04:30:00.000Z')
const TRIAL_UNTIL = '2027-02-09T04:30:00.000Z'
const profileId = '33333333-3333-4333-8333-333333333333'
const prices = [testPrice({ amountMinor: 9900 }), testPrice({ id: 'y', interval: 'year', amountMinor: 99900 })]

afterEach(() => cleanup())
beforeEach(() => vi.clearAllMocks())

describe('PlanCheckout as the auto-pay trial checkout', () => {
  it('shows the free-until line, then the three-amounts box, and the trial button', () => {
    render(<PlanCheckout {...base} defaultInterval="month" allowCoupon trial={TRIAL} />)
    expect(screen.getByTestId('trial-terms')).toHaveTextContent('Free until 9 Feb 2027. Then ₹99 per month, taken automatically. Turn off auto-renew by 7 Feb 2027 and you pay nothing.')
    const box = screen.getByTestId('auto-pay-setup')
    expect(box).toHaveTextContent('Cashfree takes ₹1 now to check your auto-pay. It’s refunded in 3–5 working days.')
    expect(box).toHaveTextContent('Your UPI app will show an auto-pay limit of up to ₹99 per month.')
    expect(box).toHaveTextContent('Your first real payment of ₹99 is taken on 9 Feb 2027.')
    expect(box).toHaveTextContent('Paying from a bank account? There’s no ₹1 check.')
    // The line comes before the box.
    expect(screen.getByTestId('trial-terms').compareDocumentPosition(box)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(screen.getByRole('button', { name: 'Start your 1-month free trial' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Have a coupon code?' })).toBeInTheDocument()
  })

  it('uses the chosen interval for the plan after the trial', () => {
    render(<PlanCheckout {...base} defaultInterval="month" trial={TRIAL} />)
    fireEvent.click(screen.getByRole('radio', { name: /Yearly/ }))
    expect(screen.getByTestId('trial-terms')).toHaveTextContent('Free until 9 Feb 2027. Then ₹999 per year, taken automatically. Turn off auto-renew by 7 Feb 2027 and you pay nothing.')
    expect(screen.getByTestId('auto-pay-setup')).toHaveTextContent('Your first real payment of ₹999 is taken on 9 Feb 2027.')
  })

  it('labels a test trial in days', () => {
    render(<PlanCheckout {...base} trial={{ ...TRIAL, buttonLabel: 'Start your 7-day free trial' }} />)
    expect(screen.getByRole('button', { name: 'Start your 7-day free trial' })).toBeInTheDocument()
  })

  it('starts the trial checkout and shows the dates the server fixed before Cashfree opens', async () => {
    mocks.start.mockResolvedValue({
      ok: true, checkoutId: 'c1', subscriptionSessionId: 's', mode: 'sandbox',
      firstCharge: { amountLabel: '₹99', on: '10 Feb 2027', limitLabel: '₹99', per: 'per month' }, coupon: null,
      trial: { trialEndsOn: '10 Feb 2027', firstChargeOn: '10 Feb 2027', cancelBy: '8 Feb 2027' },
    })
    render(<PlanCheckout {...base} defaultInterval="month" trial={TRIAL} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start your 1-month free trial' }))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith({ target: { kind: 'personal' }, interval: 'month', trial: true }))
    expect(await screen.findByTestId('authorization-notice')).toHaveTextContent('Your first real payment of ₹99 is taken on 10 Feb 2027.')
    expect(screen.getByTestId('trial-terms')).toHaveTextContent('Free until 10 Feb 2027. Then ₹99 per month, taken automatically. Turn off auto-renew by 8 Feb 2027 and you pay nothing.')
    expect(mocks.open).not.toHaveBeenCalled()
  })

  it('shows the combined free-until date and the later first charge with a free-month coupon', async () => {
    mocks.preview.mockResolvedValue({
      ok: true, code: 'WELCOME1', label: '1 extra month free', line: '1 extra month free: free until 9 Mar 2027, then ₹99 per month.',
      firstCharge: { amountLabel: '₹99', on: '9 Mar 2027', limitLabel: '₹99', per: 'per month' },
      trial: { trialEndsOn: null, firstChargeOn: '9 Mar 2027', cancelBy: '7 Mar 2027' },
    })
    render(<PlanCheckout {...base} defaultInterval="month" allowCoupon trial={TRIAL} />)
    fireEvent.click(screen.getByRole('button', { name: 'Have a coupon code?' }))
    fireEvent.change(screen.getByLabelText('Coupon code'), { target: { value: 'welcome1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(screen.getByTestId('trial-terms')).toHaveTextContent('Free until 9 Mar 2027.'))
    expect(mocks.preview).toHaveBeenCalledWith({ target: { kind: 'personal' }, interval: 'month', code: 'WELCOME1', trial: true })
    const terms = screen.getByTestId('trial-terms')
    expect(terms).toHaveTextContent('Free until 9 Mar 2027. Then ₹99 per month, taken automatically. Turn off auto-renew by 7 Mar 2027 and you pay nothing.')
    expect(terms).toHaveTextContent('Your free trial ends on 9 Feb 2027 and your coupon’s free time follows it, so the first payment is on 9 Mar 2027.')
    expect(screen.getByTestId('auto-pay-setup')).toHaveTextContent('Your first real payment of ₹99 is taken on 9 Mar 2027.')
    // The button stays the trial button; the coupon goes with it.
    fireEvent.click(screen.getByRole('button', { name: 'Start your 1-month free trial' }))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith({ target: { kind: 'personal' }, interval: 'month', couponCode: 'WELCOME1', trial: true }))
  })

  it('shows a trial refusal and refreshes the page to the current offer', async () => {
    mocks.start.mockResolvedValue({ ok: false, error: 'You have already used your free trial, so you can’t start another. You can still choose a paid plan.', trialRefused: true })
    render(<PlanCheckout {...base} trial={TRIAL} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start your 1-month free trial' }))
    expect(await screen.findByText('You have already used your free trial, so you can’t start another. You can still choose a paid plan.')).toBeInTheDocument()
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled())
  })
})

function billing(overrides: Partial<SubjectBilling> = {}): SubjectBilling {
  return { access: null, accessIsCurrent: false, checkout: null, pendingCheckout: null, payments: [], trial: null, ...overrides }
}

function trialCheckout(overrides: Partial<CheckoutRecord> = {}): CheckoutRecord {
  return {
    id: 'c1', subject: { kind: 'profile', profileId }, createdBy: profileId, planCode: 'creator_pro', planPriceId: prices[0]!.id,
    interval: 'month', amountMinor: 9900, currency: 'INR', environment: 'sandbox', providerSubscriptionId: 'snss_c1', cfSubscriptionId: null,
    sessionId: null, status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi', startsAt: TRIAL_UNTIL, couponFreeUntil: null,
    trialUntil: TRIAL_UNTIL, nextChargeAt: TRIAL_UNTIL, paidThroughAt: TRIAL_UNTIL, replacesCheckoutId: null, failureReason: null,
    lastCheckedAt: null, lastStatusEventAt: null, activatedAt: '2027-01-09T04:30:00.000Z', cancelledAt: null,
    createdAt: '2027-01-09T04:30:00.000Z', updatedAt: '2027-01-09T04:30:00.000Z',
    ...overrides,
  }
}

function access(cancelAtPeriodEnd = false) {
  return {
    id: 'a1', subject: { kind: 'profile' as const, profileId }, planCode: 'creator_pro' as const, status: 'active' as const, billingProvider: 'cashfree',
    providerSubscriptionId: 'snss_c1', periodStartedAt: '2027-01-09T04:30:00.000Z', periodEndsAt: '2027-02-12T04:30:00.000Z',
    cancelAtPeriodEnd, createdAt: '2027-01-09T04:30:00.000Z', updatedAt: '2027-01-09T04:30:00.000Z',
  }
}

function panel(view: ReturnType<typeof buildPlanBillingView>, target: { kind: 'personal' } | { kind: 'organization'; companyId: string } = { kind: 'personal' }) {
  return render(<PlanBillingPanel view={view} target={target} eyebrow="Personal plan" description="Creator Pro." anchorId="creator-pro" />)
}

describe('PlanBillingPanel and the free trial on offer', () => {
  it("'mandate': one checkout that starts the trial, no separate no-payment button", () => {
    panel(buildPlanBillingView({ plan: 'creator_pro', billing: billing(), prices, configured: true, now: AFTER, offer: { kind: 'mandate', endsAt: new Date(TRIAL_UNTIL) } }))
    const offer = screen.getByTestId('trial-offer')
    expect(within(offer).getByRole('heading', { level: 3, name: 'Try Creator Pro free for 1 month' })).toBeInTheDocument()
    expect(within(offer).getByRole('button', { name: 'Start your 1-month free trial' })).toBeInTheDocument()
    expect(within(offer).getByTestId('trial-terms')).toHaveTextContent('Free until 9 Feb 2027. Then ₹99 per month, taken automatically. Turn off auto-renew by 7 Feb 2027 and you pay nothing.')
    expect(within(offer).getByRole('radio', { name: /Monthly/ })).toBeChecked()
    expect(screen.queryByRole('button', { name: /Start free trial —/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Start your|Set up auto-pay/ })).toHaveLength(1)
    expect(document.body).not.toHaveTextContent(/no payment details/i)
  })

  it("'no_payment': today's trial box and button, and the paid plans below", () => {
    panel(buildPlanBillingView({ plan: 'creator_pro', billing: billing(), prices, configured: true, now: new Date('2026-12-13T06:00:00.000Z'), offer: { kind: 'no_payment', endsAt: new Date('2027-03-13T06:00:00.000Z') } }))
    expect(screen.getByRole('heading', { level: 3, name: 'Try Creator Pro free for 3 months' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start free trial — 3 months of Creator Pro' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Or choose a paid plan now' })).toBeInTheDocument()
    expect(screen.queryByTestId('trial-terms')).not.toBeInTheDocument()
  })

  it("'none' outside India: no trial button, the neutral line, and plans can still be bought", () => {
    panel(buildPlanBillingView({ plan: 'creator_pro', billing: billing(), prices, configured: true, now: AFTER, offer: { kind: 'none', reason: 'outside_india' } }))
    expect(screen.getByTestId('trial-region-note')).toHaveTextContent('Free trials are open to members who live in India or hold Indian nationality, and to organizations based in India.')
    expect(screen.queryByTestId('trial-offer')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /free trial/i })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Get Creator Pro' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Set up auto-pay/ })).toBeInTheDocument()
  })

  it("'none' outside India for an organization: only the organization part", () => {
    const view = buildPlanBillingView({ plan: 'organization_pro', billing: billing(), prices: [testPrice({ id: 'om', planCode: 'organization_pro', amountMinor: 199900 })], configured: true, now: AFTER, offer: { kind: 'none', reason: 'outside_india' } })
    panel(view, { kind: 'organization', companyId: '55555555-5555-4555-8555-555555555555' })
    expect(screen.getByTestId('trial-region-note').textContent).toBe('Free trials are open to organizations based in India.')
  })

  it("'none' already used: no trial button and no line", () => {
    panel(buildPlanBillingView({ plan: 'creator_pro', billing: billing(), prices, configured: true, now: AFTER, offer: { kind: 'none', reason: 'already_used' } }))
    expect(screen.queryByTestId('trial-offer')).not.toBeInTheDocument()
    expect(screen.queryByTestId('trial-region-note')).not.toBeInTheDocument()
  })

  it('a running auto-pay trial: free until, the price and the date it is taken, the cancel-by day and the turn-off control', () => {
    panel(buildPlanBillingView({ plan: 'creator_pro', billing: billing({ access: access(), accessIsCurrent: true, checkout: trialCheckout() }), prices, configured: true, now: AFTER }))
    expect(screen.getByRole('heading', { level: 2, name: 'Creator Pro · Free trial until 9 Feb 2027' })).toBeInTheDocument()
    expect(screen.getByText('Free trial until 9 Feb 2027. Then ₹99 per month, taken automatically on 9 Feb 2027. To pay nothing, turn off auto-renew by 7 Feb 2027.')).toBeInTheDocument()
    const details = screen.getByTestId('auto-pay-trial')
    expect(details).toHaveTextContent('Price after the trial₹99 per month')
    expect(details).toHaveTextContent('First payment9 Feb 2027')
    expect(details).toHaveTextContent('Trial ends9 Feb 2027')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel auto-renew' }))
    expect(screen.getByText('You won’t be charged. Pro stays on until 9 Feb 2027, then your account moves to the free plan.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Switch to yearly/ })).not.toBeInTheDocument()
  })

  it('auto-renew turned off during the trial: not charged, Pro stays on until the first-charge date', () => {
    panel(buildPlanBillingView({ plan: 'creator_pro', billing: billing({ access: access(true), accessIsCurrent: true, checkout: trialCheckout({ status: 'cancelled', cancelledAt: '2027-01-20T04:30:00.000Z' }) }), prices, configured: true, now: AFTER }))
    expect(screen.getByText('Auto-renew is off. You won’t be charged. Pro stays on until 9 Feb 2027.')).toBeInTheDocument()
    expect(screen.getByTestId('auto-pay-trial')).toHaveTextContent('First paymentNone — auto-renew is off')
    expect(screen.queryByRole('button', { name: 'Cancel auto-renew' })).not.toBeInTheDocument()
  })

  it('auto-renew turned off after the cancel-by day: the first payment may still be taken', () => {
    const now = new Date('2027-02-08T06:00:00.000Z')
    panel(buildPlanBillingView({ plan: 'creator_pro', billing: billing({ access: access(true), accessIsCurrent: true, checkout: trialCheckout({ status: 'cancelled', cancelledAt: '2027-02-08T05:00:00.000Z' }) }), prices, configured: true, now }))
    expect(screen.getByText('Auto-renew is off. The first payment on 9 Feb 2027 may still be taken, because it was already sent to your bank. Pro stays on until 9 Feb 2027.')).toBeInTheDocument()
    expect(screen.getByTestId('auto-pay-trial')).toHaveTextContent('First paymentMay still be taken on 9 Feb 2027')
  })
})

describe('PlanBillingPanel’s "Paid until" box (live Cashfree test, Dec)', () => {
  // 15 Dec 2026, 10:00 IST: a daily coupon plan paid through 15 Dec 05:00 IST, its next payment raised for 16 Dec.
  const NOW = new Date('2026-12-15T04:30:00.000Z')
  const daily = (overrides: Partial<CheckoutRecord> = {}) => trialCheckout({
    interval: 'day', amountMinor: 1000, chargeMode: 'merchant', couponAmountMinor: 500, couponPayments: 2, adminTest: true, trialUntil: null, startsAt: null,
    paidThroughAt: '2026-12-14T23:30:00.000Z', nextChargeAt: '2026-12-14T23:30:00.000Z', activatedAt: '2026-12-13T23:00:00.000Z', ...overrides,
  })
  const raised: PaymentRecord = {
    id: 'p2', checkoutId: 'c1', subject: { kind: 'profile', profileId }, providerPaymentId: 'x2', cfPaymentId: '2', paymentType: 'CHARGE', amountMinor: 500,
    currency: 'INR', status: 'pending', rawStatus: 'PENDING', failureReason: null, periodStart: null, periodEnd: null, scheduledFor: '2026-12-16T01:30:00.000Z',
    paidAt: null, createdAt: '2026-12-15T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
  }
  const current = { ...access(), periodEndsAt: '2026-12-17T23:30:00.000Z' }
  const detail = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling

  it('shows the paid-through date after it has passed, before the next debit, and keeps the cancel text', () => {
    const view = buildPlanBillingView({ plan: 'creator_pro', billing: billing({ access: current, accessIsCurrent: true, checkout: daily(), paidCycles: 1, payments: [raised] }), prices, configured: true, now: NOW })
    panel(view)
    expect(detail('Paid until')).toHaveTextContent('15 Dec 2026')
    expect(screen.queryByText('First payment pending')).not.toBeInTheDocument()
    expect(screen.getByText(/Paid until 15 Dec 2026\./)).toBeInTheDocument()
    // Turning auto-renew off now ends the plan now: unchanged.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel auto-renew' }))
    expect(screen.getByText(/ends now because no paid period is left/)).toBeInTheDocument()
  })

  it('keeps "First payment pending" for a free-month coupon whose free time sets the paid-through date', () => {
    const freeUntil = '2027-01-15T04:30:00.000Z'
    const coupon = trialCheckout({ trialUntil: null, couponFreeUntil: freeUntil, startsAt: freeUntil, paidThroughAt: freeUntil, nextChargeAt: freeUntil })
    const view = buildPlanBillingView({ plan: 'creator_pro', billing: billing({ access: { ...current, periodEndsAt: '2027-01-18T04:30:00.000Z' }, accessIsCurrent: true, checkout: coupon }), prices, configured: true, now: NOW })
    panel(view)
    expect(detail('Paid until')).toHaveTextContent('First payment pending')
  })

  it('says "First payment pending" only before any payment was taken', () => {
    const view = buildPlanBillingView({ plan: 'creator_pro', billing: billing({ access: current, accessIsCurrent: true, checkout: daily({ paidThroughAt: null }), paidCycles: 0 }), prices, configured: true, now: NOW })
    panel(view)
    expect(detail('Paid until')).toHaveTextContent('First payment pending')
  })
})
