import { chargeAttemptFromPaymentId, SCHEDULED_START_MIN_MS } from './billing-config'
import { EARLIER_PAYMENT_WENT_THROUGH_MESSAGE, type FirstChargeNotice } from './checkout-messages'
import { chargeAmountForCycle, discountProgressLine, hasStoredDiscount } from './plan-coupons'
import {
  BILLING_INTERVALS,
  INTERVAL_LABELS,
  MANDATE_TRIALS_FROM,
  PLAN_LABELS,
  TRIAL_MONTHS,
  mandateTrialEndsAt,
  pastTrialCancelBy,
  plainPurchaseFirstChargeAt,
  trialCancelBy,
  trialDaysLeft,
  trialEndsAt,
  yearlySaving,
  type BillingInterval,
  type PaidPlanCode,
} from './plans'
import type { SubjectBilling } from './subscription-repository'
import { DUPLICATE_CYCLE_RAW_STATUS, isSetAsideForEarlierPayment, paymentShownAt, SUBJECT_PAYMENTS_LIMIT, TRIAL_BILLING_PROVIDER, type CheckoutRecord, type PaymentRecord, type PlanPrice } from './subscription-types'
import {
  cancelledMandateTrialLine,
  mandateTrialButtonLabel,
  mandateTrialOfferLabel,
  noPaymentTrialOfferLabel,
  outsideIndiaTrialNote,
  runningMandateTrialLines,
} from './trial-copy'
import { trialEligibility, type TrialOffer } from './trials'
import { formatMoney } from '@/features/payments/currency'

/**
 * Turns the stored billing state into what the billing pages show, in plain words.
 * Pure: the pages and their tests both use it.
 */

export type PlanBillingState =
  /** No paid plan: choose monthly or yearly. */
  | 'free'
  /** Auto-renewing and paid up (or waiting for the first charge after approval). */
  | 'active'
  /** The last renewal failed; access continues during the grace period. */
  | 'past_due'
  /** Auto-renew is off; the plan ends at the end of the paid period. */
  | 'cancelling'
  /** Given by the Sea N Shore team (no payment mandate). */
  | 'manual'
  /** On the free trial: choose a plan before it ends; the first charge is the day it ends. */
  | 'trialing'

export type BillingHistoryRow = {
  id: string
  date: string
  description: string
  amount: string
  status: string
  tone: 'success' | 'pending' | 'failed' | 'neutral'
}

export type PlanBillingView = {
  plan: PaidPlanCode
  planLabel: string
  /**
   * Round H (H7): the plan the account is on, as the heading says it: "Free plan" when not subscribed,
   * "Creator Pro · Free trial until 15 Jan 2027" during the trial, otherwise the plan's name.
   */
  headline: string
  /**
   * Round H (H7): the free-trial offer in one line while a trial can still be started (trial-copy.ts): the no-payment
   * trial's, or from 1 Jan 2027 (and for early access) the auto-pay trial's.
   */
  trialOffer: string | null
  configured: boolean
  prices: Record<BillingInterval, { id: string; amountMinor: number } | null>
  /** e.g. "Save ₹200.00 a year — 2 months free", when yearly is cheaper. */
  yearlySavingLabel: string | null
  state: PlanBillingState
  statusLabel: string
  statusHelp: string
  current: {
    interval: BillingInterval | null
    priceLabel: string | null
    /** Next automatic payment, when auto-renew is on. */
    renewsOn: string | null
    /** Last day of access (period end, or the end of the grace period). */
    accessUntil: string | null
    /**
     * End of the last period actually paid for, while it is still ahead: access continues to here after cancelling
     * (turning auto-renew off). Null before the first payment, and once that date has passed (cancelling then ends now).
     */
    paidThrough: string | null
    /**
     * The "Paid until" date: the paid-through date, past or future, once a payment was actually taken on this mandate (a
     * daily plan between that date and its next debit still shows it). Null while nothing has been taken, even with a
     * paid-through date (a free-time coupon, a plan starting later, a trial's end): "First payment pending".
     */
    paidUntil: string | null
    paymentMethod: string | null
    autoRenew: boolean
    /**
     * Plan coupons, Part B: while a coupon's discount runs, the next payment ("₹799 on 5 Jan 2027") and how many
     * discounted payments are left ("2 of 3 discounted payments left, then ₹999 per year"). Null otherwise.
     */
    discount?: { nextPayment: string; progress: string } | null
  } | null
  /**
   * Owner (31 Dec): the member's latest new payment method was set aside because the payment on their current auto-pay
   * went through meanwhile; the exact message to show (EARLIER_PAYMENT_WENT_THROUGH_MESSAGE).
   */
  earlierPaymentNotice?: { checkoutId: string; message: string } | null
  /** A mandate waiting for the customer or their bank. */
  pending: {
    checkoutId: string
    status: 'created' | 'pending_approval' | 'failed'
    interval: BillingInterval
    priceLabel: string
    startsAt: string | null
    /** Owner (30 Nov): a scheduled first charge (₹1 authorization now): its amount and date, for the notice. */
    firstCharge: FirstChargeNotice | null
    /**
     * Owner (7 Dec): what the member sees when approving this mandate (checkout-messages.ts autoPaySetupLines): the
     * first charge above with the ₹1 check, or, for a plan charged straight away, the full price with no check.
     */
    setup: { notice: FirstChargeNotice; authorization: boolean }
  } | null
  /** When the last paid plan ended (for Free after a paid plan). */
  endedOn: string | null
  trial: {
    /** Months of the no-payment free trial this plan offers (TRIAL_MONTHS). */
    months: number
    /** A free trial can be started now (offer is not 'none'). */
    canStart: boolean
    /** While a no-payment trial runs: when it ends and how many days are left. */
    endsOn: string | null
    daysLeft: number | null
    /** Auto-pay free trials (PR 4): which trial this subject is offered now (trials.ts trialOffer). */
    offer: PlanTrialOfferView
  }
  /**
   * Auto-pay free trials (PR 4): a running auto-pay trial (the mandate's free time before its first payment), with
   * auto-renew on or off. Null otherwise (also for an old no-payment trial, which is state 'trialing').
   */
  autoPayTrial: AutoPayTrialView | null
  actions: {
    choosePlan: boolean
    /** When choosing now, the new plan starts on this date (end of the current one). */
    chooseStartsOn: string | null
    /**
     * Owner (31 Dec): with no current plan, the earliest day the first payment of a plan bought now is taken (plans.ts
     * plainPurchaseFirstChargeAt, formatted), for "What you'll see when you set up auto-pay". The checkout fixes the
     * date again on the click and the confirmation shows that one.
     */
    plainFirstChargeOn?: string | null
    cancelAutoRenew: boolean
    switchToYearly: boolean
    resumeAutoRenew: boolean
    updatePaymentMethod: boolean
  }
  history: BillingHistoryRow[]
  /**
   * Owner (2 Dec): an admin-only TEST price, charged every day, offered only when the viewer is a platform administrator
   * (page-data.ts). Null for everyone else.
   */
  adminTestPrice?: { amountMinor: number; label: string } | null
}

/** The free trial on offer, worded for the billing page. */
export type PlanTrialOfferView =
  /**
   * The auto-pay trial. freeUntil: the free-until date it would fix if started now (the checkout fixes it again when it
   * starts); testDays: an early-access test trial of that many days (null: one month); buttonLabel: "Start your 1-month
   * free trial".
   */
  | { kind: 'mandate'; freeUntil: string; cancelBy: string; testDays: number | null; buttonLabel: string }
  /** The old no-payment trial (before 1 Jan 2027): today's UI. */
  | { kind: 'no_payment' }
  /** No trial button. note: the neutral outside-India line, else null. */
  | { kind: 'none'; reason: 'already_used' | 'plan_current' | 'outside_india'; note: string | null }

export type AutoPayTrialView = {
  /** The free-until date fixed when the trial started (checkout.trialUntil). */
  trialEndsOn: string
  /** The first payment: the end of the trial, or of a free-time coupon's free time added after it. */
  firstChargeOn: string
  firstChargeAt: string
  /** The last day turning auto-renew off still stops the first payment (plans.ts trialCancelBy). */
  cancelBy: string
  /** What the first payment and those after it are: "₹99 per month". */
  price: string
  autoRenew: boolean
  /** Auto-renew was turned off after the cancel-by day: the first payment may still be taken. */
  lateCancel: boolean
  /** What "Turn off auto-renew?" says now (before or after the cancel-by day). */
  cancelConfirm: string
}

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  upi: 'UPI AutoPay',
  card: 'Card (auto-debit)',
  enach: 'Bank account (eNACH mandate)',
  pnach: 'Bank account (paper NACH mandate)',
}

/**
 * Admin › Billing › recent payments: the status chip of one payment. Owner (2 Dec): a second successful charge for a
 * payment number that was already paid (DUPLICATE_CYCLE) shows as "Paid twice: refund", to be refunded in Cashfree.
 */
export function adminPaymentStatus(payment: { status: PaymentRecord['status']; rawStatus: string | null }): { label: string; tone: 'success' | 'info' | 'danger' | 'neutral' | 'warning' } {
  if (payment.status === 'success' && payment.rawStatus === DUPLICATE_CYCLE_RAW_STATUS) return { label: 'Paid twice: refund', tone: 'warning' }
  switch (payment.status) {
    case 'success': return { label: 'Paid', tone: 'success' }
    case 'pending': return { label: 'Scheduled', tone: 'info' }
    case 'failed': return { label: 'Failed', tone: 'danger' }
    case 'cancelled': return { label: 'Cancelled', tone: 'neutral' }
    default: return { label: String(payment.status), tone: 'neutral' }
  }
}

export function paymentMethodLabel(value: string | null) {
  if (!value) return null
  return PAYMENT_METHOD_LABELS[value] ?? 'Auto-pay mandate'
}

export function formatBillingDate(value: string | null | undefined, timeZone = 'Asia/Kolkata') {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone }).format(date)
}

const DAY_MS = 24 * 60 * 60 * 1000

function laterIso(a: string | null | undefined, b: string | null | undefined) {
  const times = [a, b].filter((value): value is string => Boolean(value) && !Number.isNaN(Date.parse(value as string)))
  if (!times.length) return null
  return times.reduce((best, value) => (Date.parse(value) > Date.parse(best) ? value : best))
}

/**
 * The offer when the page did not load one (trial-offer.ts loadTrialOffer): trialOffer's rules with the default
 * settings (nobody early, nobody outside India).
 */
export function defaultTrialOffer(input: { plan: PaidPlanCode; eligibility: ReturnType<typeof trialEligibility>; now: Date }): TrialOffer {
  if (!input.eligibility.eligible) return { kind: 'none', reason: input.eligibility.reason }
  return input.now.getTime() < MANDATE_TRIALS_FROM.getTime()
    ? { kind: 'no_payment', endsAt: trialEndsAt(input.now, input.plan) }
    : { kind: 'mandate', endsAt: mandateTrialEndsAt(input.now) }
}

/** An early-access test trial's length in days (null: the normal one calendar month). */
export function mandateTrialTestDays(endsAt: Date, now: Date) {
  if (Math.abs(endsAt.getTime() - mandateTrialEndsAt(now).getTime()) < 60_000) return null
  return Math.max(1, Math.round((endsAt.getTime() - now.getTime()) / DAY_MS))
}

function trialOfferView(plan: PaidPlanCode, offer: TrialOffer, now: Date): PlanTrialOfferView {
  if (offer.kind === 'mandate') {
    const testDays = mandateTrialTestDays(offer.endsAt, now)
    return {
      kind: 'mandate',
      freeUntil: formatBillingDate(offer.endsAt.toISOString()) ?? '',
      cancelBy: formatBillingDate(trialCancelBy(offer.endsAt).toISOString()) ?? '',
      testDays,
      buttonLabel: mandateTrialButtonLabel(testDays),
    }
  }
  if (offer.kind === 'no_payment') return { kind: 'no_payment' }
  return { kind: 'none', reason: offer.reason, note: offer.reason === 'outside_india' ? outsideIndiaTrialNote(plan) : null }
}

function trialOfferLine(plan: PaidPlanCode, offer: PlanTrialOfferView) {
  if (offer.kind === 'mandate') return mandateTrialOfferLabel(plan, offer.testDays)
  if (offer.kind === 'no_payment') return noPaymentTrialOfferLabel(plan)
  return null
}

/**
 * A running auto-pay trial: a trial checkout (trialUntil) whose free time (the trial, then any free-time coupon) has
 * not ended yet. Its first payment is the end of that free time.
 */
function autoPayTrialOf(checkout: CheckoutRecord, cancelAtPeriodEnd: boolean, now: Date): AutoPayTrialView | null {
  if (!checkout.trialUntil) return null
  const firstChargeAt = laterIso(checkout.trialUntil, checkout.couponFreeUntil)
  if (!firstChargeAt || Date.parse(firstChargeAt) <= now.getTime()) return null
  const first = new Date(firstChargeAt)
  const firstChargeOn = formatBillingDate(firstChargeAt) ?? ''
  const trialEndsOn = formatBillingDate(checkout.trialUntil) ?? firstChargeOn
  const cancelBy = formatBillingDate(trialCancelBy(first).toISOString()) ?? ''
  const cancelledAt = checkout.cancelledAt && !Number.isNaN(Date.parse(checkout.cancelledAt)) ? new Date(checkout.cancelledAt) : now
  const lateNow = pastTrialCancelBy(now, first)
  return {
    trialEndsOn,
    firstChargeOn,
    firstChargeAt,
    cancelBy,
    price: discountedPriceLabel(checkout, 0),
    autoRenew: !cancelAtPeriodEnd,
    lateCancel: cancelAtPeriodEnd && pastTrialCancelBy(cancelledAt, first),
    cancelConfirm: lateNow
      ? `The first payment on ${firstChargeOn} may still be taken, because it was already sent to your bank. Pro stays on until ${firstChargeOn}.`
      : `You won’t be charged. Pro stays on until ${firstChargeOn}, then your account moves to the free plan.`,
  }
}

function priceLabel(amountMinor: number, interval: BillingInterval) {
  return `${formatMoney(amountMinor, 'INR')} ${INTERVAL_LABELS[interval].per}`
}

/** Plan coupons, Part B: "₹799 per year for 3 payments, then ₹999 per year" for a coupon checkout charged by Sea N Shore. */
function discountedPriceLabel(checkout: CheckoutRecord, paidCycles: number) {
  if (!hasStoredDiscount(checkout)) return priceLabel(checkout.amountMinor, checkout.interval)
  const left = Math.max(0, checkout.couponPayments - paidCycles)
  if (left <= 0) return priceLabel(checkout.amountMinor, checkout.interval)
  return `${priceLabel(checkout.couponAmountMinor, checkout.interval)} for ${left === 1 ? '1 more payment' : `${left} payments`}, then ${priceLabel(checkout.amountMinor, checkout.interval)}`
}

/**
 * Owner (2 Dec): the past-due text of a 'merchant' mandate, whose failed payment Sea N Shore tries once more about a
 * day later while the plan is in its grace period: "we'll try once more on <date>", or that the second try failed too.
 */
function merchantPastDueHelp(billing: SubjectBilling, checkout: CheckoutRecord, amountLabel: string, accessUntil: string | null) {
  const retries = billing.payments.filter((payment) => payment.checkoutId === checkout.id && payment.paymentType === 'CHARGE'
    && chargeAttemptFromPaymentId(checkout.id, payment.providerPaymentId)?.retry)
  const latest = retries.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null
  const until = `Your plan stays active until ${accessUntil}`
  if (latest?.status === 'pending') {
    const on = formatBillingDate(latest.scheduledFor)
    return `We couldn’t take your ${amountLabel} payment. We’ll try once more${on ? ` on ${on}` : ' in about a day'} — make sure your account has enough balance. ${until}.`
  }
  if (latest?.status === 'failed' || latest?.status === 'cancelled') {
    return `We couldn’t take your ${amountLabel} payment, and the second try didn’t go through either. ${until} — set up a different payment method to keep it.`
  }
  return `We couldn’t take your ${amountLabel} payment. We’ll try once more in about a day while your plan is still active — make sure your account has enough balance, or set up a different payment method. ${until}.`
}

/**
 * Round 2 live test (finding #1, 5 Dec): the day a 'merchant' mandate is really debited. The app schedules each charge
 * at least SCHEDULED_START_MIN_MS ahead (UPI pre-debit notice), so a renewal due today is taken tomorrow. The date of
 * the charge already raised at Cashfree when there is one, else max(due date, now + that notice).
 */
function merchantDebitDate(billing: SubjectBilling, checkout: CheckoutRecord, now: Date) {
  const raised = billing.payments
    .filter((payment) => payment.checkoutId === checkout.id && payment.paymentType === 'CHARGE' && payment.status === 'pending'
      && payment.scheduledFor && payment.rawStatus !== 'RAISING' && payment.rawStatus !== 'RAISE_ERROR')
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
  if (raised) return raised.scheduledFor
  const due = checkout.nextChargeAt ?? checkout.paidThroughAt
  if (!checkout.nextChargeAt || !due) return due
  const earliest = now.getTime() + SCHEDULED_START_MIN_MS
  return Date.parse(due) >= earliest ? due : new Date(earliest).toISOString()
}

/** Part B: successful payments of a 'merchant' mandate (from the repository, else counted from the history shown). */
function paidCyclesOf(billing: SubjectBilling, checkout: CheckoutRecord) {
  if (typeof billing.paidCycles === 'number') return billing.paidCycles
  return billing.payments.filter((payment) => payment.checkoutId === checkout.id && payment.paymentType === 'CHARGE' && payment.status === 'success'
    && payment.rawStatus !== DUPLICATE_CYCLE_RAW_STATUS).length
}

/**
 * At least one successful charge on this mandate: the repository's exact paid-cycle count when it gave one (a
 * 'merchant' mandate), else the payments shown on the page. That list holds only the newest SUBJECT_PAYMENTS_LIMIT payments (a
 * monthly member fills it in about two years), so a full list without one counts as taken: an older success may be
 * left out, and "First payment pending" must never replace a date that was paid for.
 */
function paymentTaken(billing: SubjectBilling, checkout: CheckoutRecord) {
  // Exact when the repository counted them.
  if (typeof billing.paidCycles === 'number') return billing.paidCycles > 0
  if (billing.payments.some((payment) => payment.checkoutId === checkout.id && payment.paymentType === 'CHARGE' && payment.status === 'success')) return true
  return billing.payments.length >= SUBJECT_PAYMENTS_LIMIT
}

/** "₹1,000.00 per month or ₹10,000.00 per year" from the active prices; null when none. */
export function planPriceLine(prices: readonly PlanPrice[], plan: PaidPlanCode) {
  const parts = BILLING_INTERVALS.flatMap((interval) => {
    const price = prices.find((entry) => entry.planCode === plan && entry.interval === interval && entry.active && !entry.adminOnly)
    return price ? [priceLabel(price.amountMinor, interval)] : []
  })
  return parts.length ? parts.join(' or ') : null
}

function historyRow(payment: PaymentRecord, plan: PaidPlanCode, intervalFor: (checkoutId: string) => BillingInterval | null): BillingHistoryRow {
  const date = formatBillingDate(paymentShownAt(payment)) ?? ''
  const interval = intervalFor(payment.checkoutId)
  const period = payment.periodStart && payment.periodEnd
    ? ` · ${formatBillingDate(payment.periodStart)} – ${formatBillingDate(payment.periodEnd)}`
    : ''
  const description = payment.paymentType === 'AUTH'
    ? 'Auto-pay approval'
    : `${PLAN_LABELS[plan]}${interval ? ` · ${INTERVAL_LABELS[interval].adjective.toLowerCase()}` : ''}${period}`
  const status = payment.status === 'success'
    ? { status: 'Paid', tone: 'success' as const }
    : payment.status === 'failed'
      ? { status: 'Failed — not charged', tone: 'failed' as const }
      : payment.status === 'cancelled'
        ? { status: 'Cancelled — not charged', tone: 'neutral' as const }
        : { status: 'Scheduled', tone: 'pending' as const }
  return { id: payment.id, date, description, amount: formatMoney(payment.amountMinor, 'INR'), ...status }
}

export function buildPlanBillingView(input: {
  plan: PaidPlanCode
  billing: SubjectBilling
  prices: PlanPrice[]
  configured: boolean
  now?: Date
  /** Owner (2 Dec): the plan's admin-only test price, only ever passed for a platform administrator. */
  adminTestPrice?: PlanPrice | null
  /**
   * Auto-pay free trials (PR 4): the subject's offer (trial-offer.ts loadTrialOffer, with the site setting and the
   * country rule). Without it: trialOffer's rules with the default settings.
   */
  offer?: TrialOffer | null
}): PlanBillingView {
  const now = input.now ?? new Date()
  // Owner (2 Dec): an admin-only test price is never one of the member prices shown here.
  const memberPrices = input.prices.filter((price) => !price.adminOnly)
  const { billing, plan } = input
  const planLabel = PLAN_LABELS[plan]
  const month = memberPrices.find((price) => price.planCode === plan && price.interval === 'month' && price.active) ?? null
  const year = memberPrices.find((price) => price.planCode === plan && price.interval === 'year' && price.active) ?? null
  const saving = month && year ? yearlySaving(month.amountMinor, year.amountMinor) : null
  const yearlySavingLabel = saving
    ? `Save ${formatMoney(saving.savingMinor, 'INR')} a year${saving.monthsFree >= 1 ? ` — ${saving.monthsFree} month${saving.monthsFree === 1 ? '' : 's'} free` : ''}`
    : null

  const { access, checkout } = billing
  const current = billing.accessIsCurrent ? access : null
  const trialRecord = billing.trial ?? null
  const trialRunning = current && current.billingProvider === TRIAL_BILLING_PROVIDER ? current : null
  const trialEnds = trialRunning?.periodEndsAt ? new Date(trialRunning.periodEndsAt) : null
  const offer = trialOfferView(plan, input.offer ?? defaultTrialOffer({ plan, eligibility: trialEligibility({ trial: trialRecord, currentAccess: current }), now }), now)
  const trial: PlanBillingView['trial'] = {
    months: TRIAL_MONTHS[plan],
    canStart: offer.kind !== 'none',
    endsOn: trialEnds ? formatBillingDate(trialEnds.toISOString()) : null,
    daysLeft: trialEnds ? trialDaysLeft(now, trialEnds) : null,
    offer,
  }
  const pendingSource = billing.pendingCheckout
  const pendingFirst = pendingSource ? pendingFirstCharge(pendingSource) : null
  const pending = pendingSource && (pendingSource.status === 'created' || pendingSource.status === 'pending_approval' || pendingSource.status === 'failed')
    ? {
        checkoutId: pendingSource.id,
        status: pendingSource.status,
        interval: pendingSource.interval,
        priceLabel: discountedPriceLabel(pendingSource, 0),
        startsAt: formatBillingDate(pendingSource.startsAt),
        // Part B: a coupon checkout charged by Sea N Shore always starts with the ₹1 check; its first payment is discounted.
        firstCharge: pendingFirst,
        setup: pendingFirst
          ? { notice: pendingFirst, authorization: true }
          : { notice: { amountLabel: formatMoney(pendingSource.amountMinor, 'INR'), on: null, ...mandateLimit(pendingSource) }, authorization: false },
      }
    : null

  const intervals = new Map<string, BillingInterval>()
  if (checkout) intervals.set(checkout.id, checkout.interval)
  if (pendingSource) intervals.set(pendingSource.id, pendingSource.interval)
  const history = billing.payments.map((payment) => historyRow(payment, plan, (id) => intervals.get(id) ?? null))

  const base = {
    plan,
    planLabel,
    headline: planLabel,
    trialOffer: trialOfferLine(plan, offer),
    autoPayTrial: null as AutoPayTrialView | null,
    configured: input.configured,
    prices: Object.fromEntries(BILLING_INTERVALS.map((interval) => {
      const price = memberPrices.find((entry) => entry.planCode === plan && entry.interval === interval && entry.active) ?? null
      return [interval, price ? { id: price.id, amountMinor: price.amountMinor } : null]
    })) as PlanBillingView['prices'],
    yearlySavingLabel,
    pending,
    ...(pendingSource && isSetAsideForEarlierPayment(pendingSource) ? { earlierPaymentNotice: { checkoutId: pendingSource.id, message: EARLIER_PAYMENT_WENT_THROUGH_MESSAGE } } : {}),
    history,
    trial,
    ...(input.adminTestPrice?.adminOnly && input.adminTestPrice.planCode === plan
      ? { adminTestPrice: { amountMinor: input.adminTestPrice.amountMinor, label: `Test price (admins only): ${priceLabel(input.adminTestPrice.amountMinor, input.adminTestPrice.interval)}` } }
      : {}),
  }

  if (!current) {
    const ended = access && access.periodEndsAt && Date.parse(access.periodEndsAt) <= now.getTime() ? formatBillingDate(access.periodEndsAt) : null
    return {
      ...base,
      state: 'free',
      headline: 'Free plan',
      statusLabel: 'Free plan',
      statusHelp: plan === 'organization_pro'
        ? (ended ? `This organization’s ${planLabel} plan ended on ${ended}. It is on the free plan now.` : 'This organization is on the free plan.')
        : (ended ? `Your ${planLabel} plan ended on ${ended}.` : 'You are on the free Sea N Shore Member plan.'),
      current: null,
      endedOn: ended,
      actions: {
        choosePlan: true, chooseStartsOn: null, cancelAutoRenew: false, switchToYearly: false, resumeAutoRenew: false, updatePaymentMethod: false,
        plainFirstChargeOn: formatBillingDate(plainPurchaseFirstChargeAt(now).toISOString()),
      },
    }
  }

  const accessUntil = formatBillingDate(current.periodEndsAt)
  if (trialRunning) {
    const daysLeft = trial.daysLeft ?? 0
    const whose = plan === 'organization_pro' ? 'This organization’s' : 'Your'
    return {
      ...base,
      state: 'trialing',
      headline: trial.endsOn ? `${planLabel} · Free trial until ${trial.endsOn}` : `${planLabel} · Free trial`,
      statusLabel: `Free trial — ${daysLeft} day${daysLeft === 1 ? '' : 's'} left`,
      statusHelp: `${whose} ${trial.months}-month free trial of ${planLabel} ends on ${trial.endsOn}. Choose a plan before then to keep it: the first payment is taken on the day the trial ends, not before. If you do nothing, the account returns to the free plan and anything published with ${planLabel} is locked, not deleted.`,
      current: { interval: null, priceLabel: 'Free trial', renewsOn: null, accessUntil, paidThrough: accessUntil, paidUntil: null, paymentMethod: null, autoRenew: false },
      endedOn: null,
      actions: {
        choosePlan: true,
        chooseStartsOn: accessUntil,
        cancelAutoRenew: false,
        switchToYearly: false,
        resumeAutoRenew: false,
        updatePaymentMethod: false,
      },
    }
  }
  if (current.billingProvider !== 'cashfree' || !checkout) {
    return {
      ...base,
      state: 'manual',
      // A Founding Member lifetime row (billing_provider 'lifetime', owner 1 Jan 2027): paid once, not given by the team.
      statusLabel: current.billingProvider === 'lifetime' ? 'Active — Founding Member, for life' : 'Active — given by the Sea N Shore team',
      statusHelp: current.billingProvider === 'lifetime'
        ? 'Paid once as a Founding Member. There are no renewals and no further payments for this plan.'
        : accessUntil
        ? `No payment is set up for this plan. It stays active until ${accessUntil}. You can set up auto-renew to start after that date.`
        : 'No payment is set up for this plan and it has no end date.',
      current: { interval: null, priceLabel: null, renewsOn: null, accessUntil, paidThrough: accessUntil, paidUntil: null, paymentMethod: null, autoRenew: false },
      endedOn: null,
      actions: {
        choosePlan: Boolean(current.periodEndsAt),
        chooseStartsOn: accessUntil,
        cancelAutoRenew: false,
        switchToYearly: false,
        resumeAutoRenew: false,
        updatePaymentMethod: false,
      },
    }
  }

  const paidThrough = formatBillingDate(checkout.paidThroughAt)
  const renewsOn = formatBillingDate(checkout.chargeMode === 'merchant'
    ? merchantDebitDate(billing, checkout, now)
    : checkout.nextChargeAt ?? checkout.paidThroughAt)
  // Plan coupons, Part B: a coupon checkout charged by Sea N Shore shows its next payment's own amount (discounted for
  // payments 1..N) and how many discounted payments are left; every other plan is shown exactly as before.
  const paidCycles = hasStoredDiscount(checkout) ? paidCyclesOf(billing, checkout) : 0
  const nextAmountMinor = hasStoredDiscount(checkout) ? chargeAmountForCycle(checkout, paidCycles + 1) : checkout.amountMinor
  const progress = discountProgressLine(checkout, paidCycles)
  const details = {
    interval: checkout.interval,
    priceLabel: hasStoredDiscount(checkout) ? discountedPriceLabel(checkout, paidCycles) : priceLabel(checkout.amountMinor, checkout.interval),
    renewsOn: null as string | null,
    accessUntil,
    paidThrough: checkout.paidThroughAt && Date.parse(checkout.paidThroughAt) > now.getTime() ? paidThrough : null,
    // Live Cashfree test (Dec): on a daily plan the paid-through date passes before the next debit; it was still paid.
    paidUntil: paymentTaken(billing, checkout) ? paidThrough : null,
    paymentMethod: paymentMethodLabel(checkout.paymentMethod),
    autoRenew: !current.cancelAtPeriodEnd,
    ...(hasStoredDiscount(checkout)
      ? {
          discount: progress
            ? {
                nextPayment: `${formatMoney(nextAmountMinor, 'INR')}${renewsOn ? ` on ${renewsOn}` : ''}`,
                progress: `${progress}, then ${priceLabel(checkout.amountMinor, checkout.interval)}`,
              }
            : null,
        }
      : {}),
  }
  const monthlyNow = checkout.interval === 'month'

  // Auto-pay free trials (PR 4): the mandate's free month (and any free-time coupon after it), before the first payment.
  const autoPayTrial = current.status === 'past_due' ? null : autoPayTrialOf(checkout, current.cancelAtPeriodEnd, now)
  if (autoPayTrial) {
    const trialDetails = { ...details, renewsOn: autoPayTrial.autoRenew ? autoPayTrial.firstChargeOn : null, accessUntil: autoPayTrial.firstChargeOn, paidThrough: null, paidUntil: null }
    if (!autoPayTrial.autoRenew) {
      return {
        ...base,
        autoPayTrial,
        state: 'cancelling',
        headline: `${planLabel} · Free trial until ${autoPayTrial.trialEndsOn}`,
        statusLabel: 'Auto-renew is off',
        statusHelp: cancelledMandateTrialLine({ firstChargeOn: autoPayTrial.firstChargeOn, lateCancel: autoPayTrial.lateCancel }),
        current: trialDetails,
        endedOn: null,
        actions: { choosePlan: false, chooseStartsOn: autoPayTrial.firstChargeOn, cancelAutoRenew: false, switchToYearly: false, resumeAutoRenew: true, updatePaymentMethod: false },
      }
    }
    return {
      ...base,
      autoPayTrial,
      state: 'active',
      headline: `${planLabel} · Free trial until ${autoPayTrial.trialEndsOn}`,
      statusLabel: 'Free trial — auto-pay on',
      statusHelp: runningMandateTrialLines({ trialEndsOn: autoPayTrial.trialEndsOn, price: autoPayTrial.price, firstChargeOn: autoPayTrial.firstChargeOn, cancelBy: autoPayTrial.cancelBy }).join(' '),
      current: trialDetails,
      endedOn: null,
      // No switch to yearly during the free month: the trial belongs to this mandate.
      actions: { choosePlan: false, chooseStartsOn: autoPayTrial.firstChargeOn, cancelAutoRenew: true, switchToYearly: false, resumeAutoRenew: false, updatePaymentMethod: false },
    }
  }

  if (current.cancelAtPeriodEnd) {
    const until = paidThrough ?? accessUntil
    return {
      ...base,
      state: 'cancelling',
      statusLabel: 'Auto-renew is off',
      statusHelp: `${planLabel} stays active until ${until}. After that your account moves to the free plan. Nothing more will be charged.`,
      current: { ...details, accessUntil: until },
      endedOn: null,
      actions: { choosePlan: false, chooseStartsOn: until, cancelAutoRenew: false, switchToYearly: false, resumeAutoRenew: true, updatePaymentMethod: false },
    }
  }

  if (current.status === 'past_due') {
    return {
      ...base,
      state: 'past_due',
      statusLabel: 'Payment didn’t go through',
      statusHelp: checkout.chargeMode === 'merchant'
        // Part B: Sea N Shore raised this payment; owner (2 Dec): it tries once more about a day later, within the grace.
        ? merchantPastDueHelp(billing, checkout, formatMoney(nextAmountMinor, 'INR'), accessUntil)
        : `We couldn’t take your ${details.priceLabel} renewal payment. Our payment partner retries automatically. Your plan stays active until ${accessUntil} — make sure your account has enough balance, or set up a different payment method.`,
      current: { ...details, renewsOn: null },
      endedOn: null,
      actions: { choosePlan: false, chooseStartsOn: null, cancelAutoRenew: true, switchToYearly: false, resumeAutoRenew: false, updatePaymentMethod: true },
    }
  }

  const firstChargePending = !checkout.paidThroughAt
  return {
    ...base,
    state: 'active',
    statusLabel: 'Active — renews automatically',
    statusHelp: (firstChargePending
      ? `Auto-pay is approved. The first payment of ${formatMoney(nextAmountMinor, 'INR')} is taken${renewsOn ? ` on ${renewsOn}` : ' within a few days'}; you can use ${planLabel} now.`
      : `Paid until ${paidThrough}. The next payment of ${formatMoney(nextAmountMinor, 'INR')} is taken automatically on ${renewsOn}.`)
      + (progress ? ` ${progress}, then ${priceLabel(checkout.amountMinor, checkout.interval)}. We email you before each discounted payment.` : ''),
    current: { ...details, renewsOn },
    endedOn: null,
    actions: {
      choosePlan: false,
      chooseStartsOn: paidThrough,
      cancelAutoRenew: true,
      switchToYearly: monthlyNow && Boolean(year),
      resumeAutoRenew: false,
      // Owner (31 Dec): a new payment method on a paid-up plan starts when the paid period ends (its first payment is
      // that day). Not while the first payment is still to come, nor while coupon discounts are still running (a new
      // mandate is charged the plan price).
      updatePaymentMethod: !firstChargePending && !progress,
    },
  }
}

/** The mandate's limit (the full plan price per period) that the member's UPI app shows. */
function mandateLimit(checkout: { amountMinor: number; interval: BillingInterval }) {
  return { limitLabel: formatMoney(checkout.amountMinor, 'INR'), per: INTERVAL_LABELS[checkout.interval].per }
}

/**
 * The first charge of an unfinished setup that starts with the ₹1 check: a scheduled one (trial, plan starting later)
 * or, Part B, a coupon charged by Sea N Shore (its first payment discounted). Null for a plan charged straight away.
 */
function pendingFirstCharge(checkout: CheckoutRecord): FirstChargeNotice | null {
  const on = formatBillingDate(checkout.startsAt)
  if (hasStoredDiscount(checkout)) {
    return { amountLabel: formatMoney(checkout.couponAmountMinor, 'INR'), on, discounted: true, discountPayments: checkout.couponPayments, ...mandateLimit(checkout) }
  }
  if (on) return { amountLabel: formatMoney(checkout.amountMinor, 'INR'), on, ...mandateLimit(checkout) }
  // Owner (31 Dec): a plain purchase created with a first charge date: before approval only it has next_charge_at
  // (the date sent to Cashfree), so its first payment is "on or after" that day. Older setups have none: unchanged.
  const plain = checkout.chargeMode !== 'merchant' && !checkout.trialUntil && !checkout.couponFreeUntil && checkout.status !== 'active'
    ? formatBillingDate(checkout.nextChargeAt)
    : null
  return plain ? { amountLabel: formatMoney(checkout.amountMinor, 'INR'), on: plain, onOrAfter: true, ...mandateLimit(checkout) } : null
}
