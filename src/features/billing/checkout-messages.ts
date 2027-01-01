/**
 * Shapes and copy shared by the billing server actions and the browser checkout.
 * Safe to import from client components.
 */

import { formatMoney } from '@/features/payments/currency'
import { INTERVAL_LABELS, type BillingInterval } from './plans'

export type PlanCheckoutTarget = { kind: 'personal' } | { kind: 'organization'; companyId: string }

export type StartPlanCheckoutResult =
  | {
      ok: true
      checkoutId: string
      subscriptionSessionId: string
      mode: 'sandbox' | 'production'
      /**
       * Set when a first charge date was sent (a trial, a plan starting later and, from 31 Dec, a plain purchase, whose
       * notice says "on or after"): Cashfree then takes ₹1.
       */
      firstCharge: FirstChargeNotice | null
      /** Plan coupons (owner 30 Nov): the coupon used for this checkout. */
      coupon?: { code: string; label: string } | null
      /** Auto-pay free trials: the dates this trial checkout fixed (null / absent for a plain checkout). */
      trial?: TrialCheckoutDates | null
    }
  | {
      ok: false
      error: string
      /** Auto-pay free trials: the trial was refused (already used, outside India, not offered): refresh the offer. */
      trialRefused?: boolean
      /** Ask for these, then call again with them. */
      needsContact?: { phone: boolean; email: boolean }
      /** subscriptions_unavailable: Cashfree has not switched auto-pay on for Sea N Shore yet (a trial can carry on). */
      reason?: 'subscriptions_unavailable'
      /** The coupon code was refused; nothing was set up. */
      couponRefused?: boolean
    }

/** Plan coupons (owner 30 Nov): a code's effect before checkout, from the server. */
export type PreviewPlanCouponResult =
  | {
      ok: true; code: string; label: string; line: string; firstCharge: FirstChargeNotice | null
      /** Plan coupons, Part B: a percentage off the first payments (charged by Sea N Shore), not free time. */
      discount?: boolean
      /** Auto-pay free trials: on a trial checkout, the first payment after the trial and the coupon's free time. */
      trial?: TrialCheckoutDates | null
    }
  | { ok: false; error: string; trialRefused?: boolean }

/**
 * Auto-pay free trials (PR 4), already formatted: the trial's end (null when not known, e.g. a coupon preview), the
 * first payment (the trial's end, or a free-time coupon's later end) and the last day turning auto-renew off still
 * stops it (plans.ts trialCancelBy).
 */
export type TrialCheckoutDates = { trialEndsOn: string | null; firstChargeOn: string; cancelBy: string }

/**
 * The first real charge of a mandate whose first charge is scheduled for later: "₹999" on "1 Mar 2027". Plan coupons,
 * Part B: a discounted first payment with `discounted` (and how many payments are discounted), and `on` null when it
 * is taken straight after approval. `limitLabel` / `per`: the full plan price and its period ("₹999", "per year"), the
 * mandate's limit (plan_max_amount) that the member's UPI app shows.
 */
export type FirstChargeNotice = {
  amountLabel: string
  on: string | null
  /**
   * Owner (31 Dec): `on` is the earliest day, not the exact one: a plain purchase's first charge date sent to Cashfree,
   * which Cashfree may move a few days later for the method used (eNACH T+4). Said as "on or after".
   */
  onOrAfter?: boolean
  discounted?: boolean
  discountPayments?: number
  limitLabel: string
  per: string
}

/** The refundable check Cashfree takes to set up a mandate (cashfree-subscriptions.ts, MANDATE_AUTHORIZATION_RUPEES). */
export const AUTHORIZATION_LINE = 'Cashfree takes ₹1 now to check your auto-pay. It’s refunded in 3–5 working days.'

export const AUTO_PAY_SETUP_TITLE = 'What you’ll see when you set up auto-pay'

/** After approval (the "auto-pay is set up" email): the same check, in the past tense. */
export const AUTHORIZATION_DONE_LINE = 'Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.'

/**
 * Owner (7 Dec): what the member sees when setting up auto-pay, in three simple lines: the ₹1 check, the limit the UPI
 * app shows (the most that can ever be taken, not a charge), and when the first real payment is taken. Shown above the
 * "Set up auto-pay" button, before Cashfree opens, on the "Auto-pay setup not finished" panel, and (with `after`) in
 * the "auto-pay is set up" email.
 *
 * `authorization`: Cashfree takes the refundable ₹1 check. True for every mandate whose first charge is scheduled for
 * later (a trial, a plan starting later, a free-time coupon) and every coupon charged by Sea N Shore; false for a plan
 * charged straight away, where the app asks Cashfree for no separate check (createSubscription), and for a bank
 * account (eNACH) mandate, whose check is always ₹0 at Cashfree.
 *
 * `method` (known once the mandate is approved): where the limit shows. `after`: the email sent after approval.
 *
 * Owner (7 Dec): a plan charged straight away says "within 4 days of approving" (Cashfree schedules that first charge
 * itself; tighten it once the billing report's BILL_FIRST_CHARGE line shows real timing). Before the member picks a
 * method, a last line covers a bank account (eNACH): no ₹1 check, and the bank's few working days to approve. Once a
 * bank mandate is approved, no date is promised for an unscheduled first payment ("in the next few working days").
 */
export function autoPaySetupLines(notice: FirstChargeNotice, authorization = true, options: { method?: string | null; after?: boolean } = {}): string[] {
  const bank = options.method === 'enach' || options.method === 'pnach'
  const check = authorization && !bank
  const where = bank ? 'Your bank' : options.method === 'card' ? 'Your card issuer' : 'Your UPI app'
  const shows = options.after ? 'shows' : 'will show'
  const payments = notice.discounted && notice.discountPayments ? notice.discountPayments : null
  const limit = payments
    ? `${where} ${shows} up to ${notice.limitLabel} ${notice.per} (the full price). We only take ${notice.amountLabel} for the first ${payments === 1 ? 'payment' : `${payments} payments`} and email you before each one.`
    : `${where} ${shows} an auto-pay limit of up to ${notice.limitLabel} ${notice.per}. That’s the most that can ever be taken, not a charge.`
  const when = notice.on
    ? `on ${notice.on}`
    : bank ? 'in the next few working days'
      : authorization ? `about a day after you ${options.after ? 'approved' : 'approve'} auto-pay` : 'within 4 days of approving auto-pay'
  // Owner (31 Dec): before approval a plain purchase only knows the earliest day of its first payment.
  const first = notice.on && notice.onOrAfter
    ? `Your first payment of ${notice.amountLabel} will be taken on or after ${notice.on}.`
    : `Your ${check ? 'first real payment' : 'first payment'} of ${notice.amountLabel} is taken ${when}.`
  const lines = check ? [options.after ? AUTHORIZATION_DONE_LINE : AUTHORIZATION_LINE, limit, first] : [limit, first]
  if (options.after || options.method) return lines
  return [...lines, `${BANK_ACCOUNT_LEAD}${check ? ' There’s no ₹1 check.' : ''} ${BANK_ACCOUNT_LINE}`]
}

/** Owner (7 Dec): the box's last line, for a member who pays from a bank account (eNACH) instead. */
export const BANK_ACCOUNT_LEAD = 'Paying from a bank account?'
export const BANK_ACCOUNT_LINE = 'Your bank takes a few working days to approve the auto-pay. We’ll email you once it’s approved, and your first payment is taken after that.'

/**
 * Owner (7 Dec): the "What you'll see when you set up auto-pay" lines for the current choice, before anything is set
 * up. With a coupon, its first payment as the server worked it out for this interval (`couponFirstCharge`); a plan
 * starting later (a trial, the current period) starts with the ₹1 check and its first payment on that date; otherwise
 * the first payment is taken when the member approves, with no separate check. The limit is always the full price.
 */
export function setupFor(input: {
  amount: number | null
  interval: BillingInterval
  startsOn: string | null
  couponFirstCharge?: FirstChargeNotice | null
  /**
   * Owner (31 Dec): for a plain purchase (no trial, coupon or current plan), the earliest day its first payment would be
   * taken if started now (plans.ts plainPurchaseFirstChargeAt, formatted). The checkout then starts with the ₹1 check.
   */
  plainFirstChargeOn?: string | null
}): { notice: FirstChargeNotice; authorization: boolean } | null {
  if (input.amount === null) return null
  const full = formatMoney(input.amount, 'INR')
  const limit = { limitLabel: full, per: INTERVAL_LABELS[input.interval].per }
  if (input.couponFirstCharge) return { notice: input.couponFirstCharge, authorization: true }
  // A free-time coupon always has a date and a Part B coupon always has a first charge: the ₹1 check either way.
  if (input.couponFirstCharge === null) return { notice: { amountLabel: full, on: input.startsOn, ...limit }, authorization: true }
  if (input.startsOn) return { notice: { amountLabel: full, on: input.startsOn, ...limit }, authorization: true }
  if (input.plainFirstChargeOn) return { notice: { amountLabel: full, on: input.plainFirstChargeOn, onOrAfter: true, ...limit }, authorization: true }
  return { notice: { amountLabel: full, on: null, ...limit }, authorization: false }
}

/** "Start again" on an unfinished setup: what happened to the old one. */
export type RestartPlanCheckoutResult =
  | { ok: true; state: 'restarted' | 'active' | 'pending_approval'; title: string; message: string }
  | { ok: false; error: string }

/** "Reopen Cashfree window" on an unfinished setup, after a page reload. */
export type ReopenPlanCheckoutResult =
  | { ok: true; checkoutId: string; subscriptionSessionId: string; mode: 'sandbox' | 'production'; firstCharge: FirstChargeNotice | null }
  | { ok: false; error: string }

/** What the page shows while / after the customer approves the mandate. */
export type PlanCheckoutState = 'waiting' | 'pending_approval' | 'active' | 'failed' | 'closed' | 'unknown'

export type CheckPlanCheckoutResult = { state: PlanCheckoutState; title: string; message: string }

export type CancelAutoRenewResult = { ok: true; message: string } | { ok: false; error: string }

export const BILLING_NOT_CONFIGURED_TITLE = 'Online payment isn’t set up yet'
export const BILLING_NOT_CONFIGURED_MESSAGE = 'Sea N Shore is finishing its payment setup. Nothing can be charged until it is ready. To get the plan sooner, contact the Sea N Shore team.'
/** Cashfree has not activated Subscriptions (auto-pay) for the Sea N Shore account yet. One-time payments still work. */
export const AUTOPAY_UNAVAILABLE_MESSAGE = 'Auto-pay isn’t available yet. We’re finishing setup with our payment provider — please try again later or contact info@beaufortmarine.in.'
export const CONTACT_REQUIRED_MESSAGE = 'Our payment partner needs your mobile number and email address to set up auto-renew and send you payment notices.'
export const EMAIL_INVALID_MESSAGE = 'Enter a valid email address, for example name@example.com.'

/**
 * Owner (31 Dec), word for word: a new payment method was set aside because the payment on the member's current auto-pay
 * went through meanwhile (the plan continues on it, nothing was charged twice). Shown where the member sees the result
 * of the change: the status check in the checkout, the banner after returning from Cashfree, and the billing page.
 */
export const EARLIER_PAYMENT_WENT_THROUGH_MESSAGE = 'Your earlier payment went through, so your plan continues and you were not charged again. You can change your payment method now; the new one will start when this period ends.'

export function earlierPaymentWentThroughCopy(planLabel: string): CheckPlanCheckoutResult {
  return { state: 'active', title: `${planLabel} continues`, message: EARLIER_PAYMENT_WENT_THROUGH_MESSAGE }
}

export function checkoutStateCopy(state: PlanCheckoutState, context: { planLabel: string; renewsOn?: string | null }): CheckPlanCheckoutResult {
  switch (state) {
    case 'active':
      return {
        state,
        title: `${context.planLabel} is active`,
        message: context.renewsOn
          ? `Auto-renew is on. The next payment is taken on ${context.renewsOn}.`
          : 'Auto-renew is on. You can use your new plan right away.',
      }
    case 'pending_approval':
      return {
        state,
        title: 'Waiting for your bank to approve',
        message: `Your bank is reviewing the auto-pay mandate. This usually takes a few minutes and can take up to 2 working days for bank account mandates. ${context.planLabel} switches on as soon as it is approved — you don’t need to do anything else.`,
      }
    case 'failed':
      return {
        state,
        title: 'Auto-pay wasn’t set up',
        message: 'The mandate was not approved, so no money was taken. You can try again, or use a different UPI app, card or bank account.',
      }
    case 'closed':
      return {
        state,
        title: 'This setup was closed',
        message: 'This auto-pay setup was cancelled before it started. No money was taken. Start again whenever you are ready.',
      }
    case 'waiting':
      return {
        state,
        title: 'Finish approving auto-pay',
        message: 'Complete the approval in the Cashfree window (it may have opened in a new tab). This page updates on its own once you’re done.',
      }
    default:
      return {
        state: 'unknown',
        title: 'We couldn’t check the status yet',
        message: 'Our payment partner didn’t answer just now. If you approved the mandate, your plan switches on automatically within a few minutes. Refresh this page to check.',
      }
  }
}
