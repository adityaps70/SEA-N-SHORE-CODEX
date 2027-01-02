import type { ViewerConfirmResult } from '@/features/payments/order-handler-types'
import { billingRefusalMessage } from '@/features/tax/billing'
import { FoundingOfferClosedError } from './founding-member'
import { FoundingBillingDetailsError, LifetimeRefundRefusedError, type LifetimeRefundRefusal } from './founding-member-repository'
import { FoundingPendingSignUpError, FoundingTermsOutdatedError, type FoundingCheckoutOutcome } from './founding-member-service'

/** What members read about the Founding Member checkout and refund. Plain words; never a provider message. */

export const FOUNDING_RETURN = { returnHref: '/settings/billing', returnLabel: 'Go to Plan & billing' } as const

export function foundingOfferClosedMessage(reason: FoundingOfferClosedError['reason']) {
  switch (reason) {
    case 'ended':
      return 'The Founding Member plan has ended.'
    case 'sold_out':
      return 'Every Founding Member place is taken. The plan is sold out.'
    case 'already_member':
      return 'You are already a Founding Member.'
    default:
      return 'The Founding Member plan is not on sale right now.'
  }
}

export function foundingRefundRefusalMessage(reason: LifetimeRefundRefusal) {
  switch (reason) {
    case 'window_closed':
      return 'The 7 days for a refund have passed, so this payment cannot be refunded.'
    case 'refund_in_progress':
      return 'Your refund is already on its way.'
    case 'already_refunded':
      return 'This payment has already been refunded.'
    case 'not_owner':
    case 'not_paid':
      return 'We could not find a payment to refund.'
    default:
      return 'This refund cannot be started here. Write to us and we will help.'
  }
}

/** The message for an error from starting a Founding Member checkout. */
export function foundingCheckoutErrorMessage(error: unknown): string | null {
  if (error instanceof FoundingOfferClosedError) return foundingOfferClosedMessage(error.reason)
  if (error instanceof FoundingBillingDetailsError) return billingRefusalMessage(error.reason)
  if (error instanceof FoundingTermsOutdatedError) return 'The terms have changed. Read them again and tick the box to continue.'
  if (error instanceof FoundingPendingSignUpError) return 'You have a Creator Pro sign-up waiting for your bank. Finish or cancel it in Plan & billing first.'
  if (error instanceof LifetimeRefundRefusedError) return foundingRefundRefusalMessage(error.reason)
  return null
}

/** The /payments/return page (and the in-page confirm) after a check with Cashfree. */
export function foundingViewerResult(outcome: FoundingCheckoutOutcome | null): ViewerConfirmResult {
  if (!outcome) {
    return { state: 'not_found', title: 'We could not find this payment', message: 'Open Plan & billing to see your plan.', ...FOUNDING_RETURN }
  }
  switch (outcome.state) {
    case 'active':
      return { state: 'paid', title: 'Welcome, Founding Member', message: 'Your Founding Member plan has started: Creator Pro for life. Your GST invoice is on its way by email.', ...FOUNDING_RETURN }
    case 'finishing':
      return { state: 'paid', title: 'Payment received', message: 'We are stopping your monthly or yearly auto-pay, then your Founding Member plan starts. You keep Creator Pro meanwhile. This usually takes a minute.', ...FOUNDING_RETURN }
    case 'processing':
      return { state: 'processing', title: 'Waiting for your bank', message: 'Your bank has not confirmed the payment yet. We will update your plan as soon as it does.', ...FOUNDING_RETURN }
    case 'failed':
      return { state: 'failed', title: 'Payment not completed', message: 'Your payment did not go through. No money was taken. You can try again from Plan & billing.', ...FOUNDING_RETURN }
    case 'expired':
      return { state: 'expired', title: 'Checkout closed', message: 'This checkout has closed and no money was taken. Your held place has been released.', ...FOUNDING_RETURN }
    case 'refund_due':
      return { state: 'refund_due', title: 'Your payment is being returned', message: refundDueMessage(outcome.order.refundDueReason), ...FOUNDING_RETURN }
    case 'refund_pending':
      return { state: 'refund_due', title: 'Refund on its way', message: 'Your full refund has been started. It usually reaches your account in 5 to 7 working days.', ...FOUNDING_RETURN }
    case 'refunded':
      return { state: 'refunded', title: 'Payment refunded', message: 'This payment was refunded in full.', ...FOUNDING_RETURN }
    default:
      return { state: 'not_paid', title: 'No payment yet', message: 'We have not received a payment for this checkout. No money was taken.', ...FOUNDING_RETURN }
  }
}

function refundDueMessage(reason: string | null) {
  if (reason === 'over_limit') return 'Every Founding Member place was taken before your payment arrived, so we are returning it in full.'
  if (reason === 'already_member') return 'You already have the Founding Member plan, so we are returning this payment in full.'
  return 'This payment could not be used for the plan, so we are returning it in full.'
}
