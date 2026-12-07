/**
 * Shapes and copy shared by the billing server actions and the browser checkout.
 * Safe to import from client components.
 */

export type PlanCheckoutTarget = { kind: 'personal' } | { kind: 'organization'; companyId: string }

export type StartPlanCheckoutResult =
  | {
      ok: true
      checkoutId: string
      subscriptionSessionId: string
      mode: 'sandbox' | 'production'
      /** Set when the first charge is scheduled for later (a trial, or a plan starting later): Cashfree then takes ₹1. */
      firstCharge: FirstChargeNotice | null
      /** Plan coupons (owner 30 Nov): the coupon used for this checkout. */
      coupon?: { code: string; label: string } | null
    }
  | {
      ok: false
      error: string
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
    }
  | { ok: false; error: string }

/**
 * The first real charge of a mandate whose first charge is scheduled for later: "₹999" on "1 Mar 2027". Plan coupons,
 * Part B: a discounted first payment with `discounted`, and `on` null when it is taken straight after approval.
 */
export type FirstChargeNotice = { amountLabel: string; on: string | null; discounted?: boolean; /** Owner (6 Dec): a USD mandate shows a $1 check. */ currency?: 'INR' | 'USD' }

/**
 * Owner (30 Nov): a mandate with a scheduled first charge is set up with a refundable ₹1 authorization
 * (cashfree-subscriptions.ts, MANDATE_AUTHORIZATION_RUPEES). Said before Cashfree opens and while setup is pending.
 * Part B: a coupon checkout charged by Sea N Shore is always set up this way, and we email before each payment.
 */
export function authorizationNotice(notice: FirstChargeNotice) {
  const when = notice.on ? `on ${notice.on}` : 'about a day after you approve auto-pay'
  const check = mandateCheckLabel(notice.currency ?? 'INR')
  const base = `You’ll see ${check} in Cashfree. It’s a refundable check to set up auto-pay. ${notice.amountLabel} is charged ${when}${notice.currency === 'USD' ? ' in US dollars (USD)' : ''}.`
  return notice.discounted ? `${base} We email you before each discounted payment.` : base
}

/** Owner (6 Dec): the refundable mandate check as members see it: "₹1", or "$1" on a USD (card) mandate. */
export function mandateCheckLabel(currency: 'INR' | 'USD') {
  return currency === 'USD' ? '$1' : '₹1'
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
