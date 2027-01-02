'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import type { ConfirmCheckoutResult, StartCheckoutResult } from '@/features/payments/checkout-types'
import { loadCheckoutCustomer, PHONE_INVALID_MESSAGE, PHONE_REJECTED_MESSAGE, PHONE_REQUIRED_MESSAGE } from '@/features/payments/customer-contact'
import {
  CustomerPhoneRejectedError,
  CustomerPhoneRequiredError,
  PaymentGatewayUnavailableError,
  PaymentsNotConfiguredError,
  RefundFailedError,
} from '@/features/payments/event-payment-service'
import { billingInputSchema, billingRefusalMessage } from '@/features/tax/billing'
import { foundingCheckoutErrorMessage, foundingViewerResult } from './founding-member-messages'
import { foundingMemberService } from './founding-member-runtime'
import { FOUNDING_MEMBER_PATHS } from './founding-member-service'

/**
 * Founding Member: the member's own checkout, payment check and refund (website only; the app never offers it).
 * Every price, place and rule is decided on the server; these only pass on what the member chose and typed.
 */

export type FoundingRefundResult = { ok: true; message: string } | { ok: false; error: string }

const startSchema = z.object({
  phone: z.string().trim().max(30).optional(),
  billing: billingInputSchema,
  termsVersion: z.string().trim().min(1).max(40),
  termsAccepted: z.literal(true),
})

const confirmSchema = z.object({
  orderId: z.string().uuid(),
  proof: z.object({
    providerPaymentId: z.string().trim().min(1).max(100).optional(),
    signature: z.string().trim().min(1).max(200).optional(),
  }).nullable().optional(),
})

const NOT_CONFIGURED = 'Payments are not set up yet. No money was taken.'
const UNREACHABLE = 'We could not reach the payment service. No money was taken. Please try again in a few minutes.'

function refresh() {
  for (const path of FOUNDING_MEMBER_PATHS) {
    try {
      revalidatePath(path)
    } catch {
      // Best effort; the change itself is already saved.
    }
  }
}

/** Creates (or reopens) the member's Founding Member order with a held place and opens Cashfree's checkout. */
export async function startFoundingMemberCheckoutAction(input: {
  phone?: string
  billing?: unknown
  termsVersion?: string
  termsAccepted?: boolean
}): Promise<StartCheckoutResult> {
  if (input?.termsAccepted !== true) return { ok: false, error: 'Tick the box to accept the Founding Member terms before you pay.' }
  const parsed = startSchema.safeParse(input)
  if (!parsed.success) {
    const fields = new Set(parsed.error.issues.map((issue) => String(issue.path[0])))
    if (fields.has('phone')) return { ok: false, error: PHONE_INVALID_MESSAGE, needsPhone: true }
    if (fields.has('billing')) return { ok: false, error: billingRefusalMessage('billing_state_required') }
    return { ok: false, error: 'The terms have changed. Read them again and tick the box to continue.' }
  }
  try {
    const user = await requireAwsUser()
    const { customer, invalidPhone } = await loadCheckoutCustomer(user, parsed.data.phone)
    if (invalidPhone) return { ok: false, error: PHONE_INVALID_MESSAGE, needsPhone: true }
    const checkout = await foundingMemberService.startCheckout({
      profileId: user.id,
      customer,
      billing: parsed.data.billing ?? {},
      termsVersion: parsed.data.termsVersion,
    })
    refresh()
    return {
      ok: true,
      checkout: {
        orderId: checkout.orderId,
        client: checkout.client,
        prefill: { email: customer.email, phone: customer.phone, name: customer.name },
      },
    }
  } catch (error) {
    if (error instanceof CustomerPhoneRequiredError) return { ok: false, error: PHONE_REQUIRED_MESSAGE, needsPhone: true }
    if (error instanceof CustomerPhoneRejectedError) return { ok: false, error: PHONE_REJECTED_MESSAGE, needsPhone: true }
    if (error instanceof PaymentsNotConfiguredError) return { ok: false, error: NOT_CONFIGURED }
    if (error instanceof PaymentGatewayUnavailableError) return { ok: false, error: UNREACHABLE }
    const message = foundingCheckoutErrorMessage(error)
    if (message) return { ok: false, error: message }
    console.error('founding_member_checkout_start_failed', { name: error instanceof Error ? error.name : null })
    return { ok: false, error: 'We could not start the payment. No money was taken. Please try again.' }
  }
}

/** The browser says Cashfree's checkout finished. Only Cashfree's own answer, read on the server, counts. */
export async function confirmFoundingMemberPaymentAction(input: { orderId: string; proof?: { providerPaymentId?: string; signature?: string } | null }): Promise<ConfirmCheckoutResult> {
  const parsed = confirmSchema.safeParse(input)
  if (!parsed.success) return { ok: false, state: 'error', error: 'We could not find this checkout.' }
  try {
    const user = await requireAwsUser()
    const outcome = await foundingMemberService.confirmCheckout({ profileId: user.id, orderId: parsed.data.orderId, proof: parsed.data.proof ?? undefined })
    refresh()
    const result = foundingViewerResult(outcome)
    if (result.state === 'paid') return { ok: true, state: 'paid', message: result.message }
    return { ok: false, state: result.state === 'not_found' ? 'error' : result.state, error: result.message }
  } catch (error) {
    if (error instanceof PaymentsNotConfiguredError) return { ok: false, state: 'error', error: NOT_CONFIGURED }
    console.error('founding_member_confirm_failed', { name: error instanceof Error ? error.name : null })
    return { ok: false, state: 'error', error: 'We could not check your payment just now. If money was taken, your plan will update within a few minutes.' }
  }
}

/** The member asks for their own full refund, within 7 days of paying. Ends the plan and the badge once refunded. */
export async function requestFoundingMemberRefundAction(orderId: unknown): Promise<FoundingRefundResult> {
  const id = z.string().uuid().safeParse(orderId)
  if (!id.success) return { ok: false, error: 'We could not find a payment to refund.' }
  try {
    const user = await requireAwsUser()
    const outcome = await foundingMemberService.refund({
      orderId: id.data,
      actor: { type: 'member', profileId: user.id },
      reason: 'member_requested_within_window',
      memberProfileId: user.id,
    })
    refresh()
    return outcome.state === 'refunded'
      ? { ok: true, message: 'Your ₹50,000 has been refunded in full. It usually reaches your account in 5 to 7 working days. Your Founding Member plan has ended.' }
      : { ok: true, message: 'Your full refund has been started. Your plan ends once the payment partner confirms it, usually within a day.' }
  } catch (error) {
    if (error instanceof RefundFailedError) return { ok: false, error: 'The payment partner could not start the refund. Nothing has changed. Please try again later or write to us.' }
    if (error instanceof PaymentsNotConfiguredError) return { ok: false, error: NOT_CONFIGURED }
    const message = foundingCheckoutErrorMessage(error)
    if (message) return { ok: false, error: message }
    console.error('founding_member_refund_request_failed', { name: error instanceof Error ? error.name : null })
    return { ok: false, error: 'We could not start the refund. Nothing has changed. Please try again.' }
  }
}
