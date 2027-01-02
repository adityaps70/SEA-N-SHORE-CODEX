import { withTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import {
  cashfreeNotifyUrl,
  CustomerPhoneRejectedError,
  CustomerPhoneRequiredError,
  PaymentGatewayUnavailableError,
  PaymentsNotConfiguredError,
  paymentReturnUrl,
  RefundFailedError,
  siteUrlFromEnvironment,
} from '@/features/payments/event-payment-service'
import { GATEWAY_ORDER_LIFETIME_MINUTES } from '@/features/payments/event-payment-rules'
import type { GatewayOrderEvent, OrderHandlerResult } from '@/features/payments/order-handler-types'
import { refundIdFor } from '@/features/payments/order-ids'
import { PaymentProviderError, type CheckoutClient, type CheckoutCustomer, type CheckoutProof, type PaymentGateway } from '@/features/payments/types'
import type { BillingInput } from '@/features/tax/billing'
import { issueCreditNoteForLifetimeOrder, issueInvoiceForLifetimeOrder, withTaxSavepoint } from '@/features/tax/tax-document-repository'
import { FOUNDING_MEMBER_CURRENCY } from './founding-member'
import {
  attachLifetimeProviderSession,
  createLifetimeOrder,
  findLifetimeOrderById,
  findLifetimeOrderByProviderOrderId,
  findLifetimeOrderForProfile,
  grantLifetimeAccess,
  LifetimeCurrentPlanError,
  lifetimeOrdersReady,
  listLifetimeOrdersAwaitingAccess,
  markLifetimeOrderPaid,
  markLifetimeOrderRefunded,
  recordLifetimeAttemptFailure,
  recordLifetimeRefundResult,
  recordLifetimeSecondPayment,
  releaseLifetimeHold,
  requestLifetimeRefund,
  type LifetimeActor,
  type LifetimeOrder,
} from './founding-member-repository'
import { FOUNDING_MEMBER_TERMS_VERSION } from './founding-member-terms'

/**
 * Founding Member, Lifetime: the Cashfree one-time checkout, the payment (webhook and return page), lifetime access with
 * the handover from a current plan, the GST invoice, and the full refund. Website only (never offered in the app).
 *
 * Nothing here can start while the admin switch is off: createLifetimeOrder refuses first, and every later step needs
 * an order that was created while it was on. Cashfree is only ever called outside a database transaction.
 *
 * Handover: a member who already has Creator Pro keeps it until the lifetime plan starts. A no-payment trial, or a plan
 * an admin gave, ends inside the grant. A plan on Cashfree auto-pay (monthly, yearly, auto-pay trial) is stopped at
 * Cashfree first, with the same cancel the member's own "Turn off auto-renew, end now" uses (stopAutoPay), then the
 * grant runs. If Cashfree cannot be reached the order stays paid without access yet; the member keeps their current
 * plan meanwhile, and the next webhook, return-page visit, Plan & billing visit or admin "Finish" tries again.
 */

export class FoundingTermsOutdatedError extends Error {
  constructor() {
    super('founding_terms_outdated')
    this.name = 'FoundingTermsOutdatedError'
  }
}

/** The member has a Creator Pro sign-up still waiting for their bank; it could start a second plan later. */
export class FoundingPendingSignUpError extends Error {
  constructor() {
    super('founding_pending_sign_up')
    this.name = 'FoundingPendingSignUpError'
  }
}

/** What the browser gets to open Cashfree's checkout. Never contains secrets. */
export type FoundingCheckoutSession = {
  orderId: string
  client: CheckoutClient
  amountMinor: number
  currency: typeof FOUNDING_MEMBER_CURRENCY
}

/**
 * Where an order stands after a payment check:
 * - active: lifetime access has started;
 * - finishing: paid and kept, access starts once the current auto-pay is stopped (retried automatically);
 * - processing / not_paid / failed / expired: no payment kept (yet);
 * - refund_due: the payment is being returned in full (wrong amount, already a member, every place taken);
 * - refund_pending / refunded: a refund is on its way or done.
 */
export type FoundingCheckoutOutcome =
  | { state: 'active' | 'finishing' | 'processing' | 'not_paid' | 'expired' | 'refund_due' | 'refund_pending' | 'refunded'; order: LifetimeOrder }
  | { state: 'failed'; order: LifetimeOrder; message: string | null }

export type FoundingRefundOutcome = { state: 'refunded' | 'refund_pending'; order: LifetimeOrder }

/** Pages to refresh after a Founding Member order changes. */
export const FOUNDING_MEMBER_PATHS = ['/pricing', '/settings/billing', '/profile', '/admin/billing/founding-members'] as const

type Client = Pick<DatabaseQueryClient, 'query'>
type Transaction = <T>(work: (client: Client) => Promise<T>) => Promise<T>

export function createFoundingMemberService(deps: {
  /** Cashfree, or null when it is not set up. The plan is sold through Cashfree only. */
  getGateway: () => Promise<PaymentGateway | null>
  /** True while the member has a Creator Pro checkout waiting for their bank (subscription-repository pendingCheckout). */
  hasPendingPlanSignUp: (profileId: string) => Promise<boolean>
  /**
   * Stops the member's Creator Pro auto-pay at Cashfree and ends that plan now (subscription-service cancelAutoRenew
   * with endNow). Resolves when there is nothing left to stop.
   */
  stopAutoPay: (profileId: string) => Promise<void>
  /**
   * Founding Member review (owner, 1 Jan 2027): once lifetime access has started, closes EVERY open Creator Pro mandate
   * of the member and cancels it at Cashfree (subscription-service closeMandatesForLifetimePlan); the billing job
   * repeats it if this fails.
   */
  closeOpenMandates?: (profileId: string) => Promise<unknown>
  transaction?: Transaction
  log?: (message: string, details?: Record<string, unknown>) => void
  siteUrl?: () => string | null
  /** The origin the buyer is on, for the return URL (the webhook URL stays canonical). */
  returnSiteUrl?: () => Promise<string | null>
  now?: () => Date
}) {
  const transaction: Transaction = deps.transaction ?? ((work) => withTransaction((client) => work(client)))
  const log = deps.log ?? ((message, details) => console.error(message, details ?? {}))
  const siteUrl = deps.siteUrl ?? (() => siteUrlFromEnvironment())
  const returnSiteUrl = deps.returnSiteUrl ?? (async () => siteUrl())
  const now = deps.now ?? (() => new Date())
  const closeOpenMandates = deps.closeOpenMandates ?? (async () => undefined)

  /** After lifetime access started (committed): every other open mandate closed and cancelled. Never throws. */
  async function afterLifetimeStarted(profileId: string | null, orderId: string) {
    if (!profileId) return
    try {
      await closeOpenMandates(profileId)
    } catch (error) {
      // The billing job closes them on its next run (listLifetimeMembersWithOpenMandates).
      log('founding_member_mandates_close_failed', { orderId, message: error instanceof Error ? error.name : null })
    }
  }

  async function cashfree() {
    const gateway = await deps.getGateway()
    if (!gateway || gateway.name !== 'cashfree') throw new PaymentsNotConfiguredError()
    return gateway
  }

  /** Creates (or reopens) the member's order with a held place, then Cashfree's checkout for it. */
  async function startCheckout(input: {
    profileId: string
    customer: CheckoutCustomer
    billing: BillingInput
    /** The terms version the member accepted on the page; must be the current one. */
    termsVersion: string
  }): Promise<FoundingCheckoutSession> {
    if (input.termsVersion !== FOUNDING_MEMBER_TERMS_VERSION) throw new FoundingTermsOutdatedError()
    const gateway = await cashfree()
    if (gateway.requiresCustomerPhone && !input.customer.phone) throw new CustomerPhoneRequiredError()
    if (await deps.hasPendingPlanSignUp(input.profileId)) throw new FoundingPendingSignUpError()
    const at = now()
    const prepared = await transaction((client) => createLifetimeOrder(client, {
      profileId: input.profileId,
      now: at,
      termsVersion: input.termsVersion,
      billing: input.billing,
    }))
    const order = prepared.order

    if (prepared.reused && order.providerSessionId) {
      const client = gateway.restoreCheckout({
        providerOrderId: order.providerOrderId,
        providerSessionId: order.providerSessionId,
        amountMinor: order.amountMinor,
        currency: order.currency,
      })
      if (client) return { orderId: order.id, client, amountMinor: order.amountMinor, currency: order.currency }
    }

    try {
      const checkout = await gateway.createCheckout({
        gatewayOrderId: order.providerOrderId,
        amountMinor: order.amountMinor,
        currency: order.currency,
        customer: input.customer,
        description: 'Sea N Shore Founding Member: Creator Pro for life',
        returnUrl: paymentReturnUrl(await returnSiteUrl(), order.providerOrderId),
        notifyUrl: cashfreeNotifyUrl(siteUrl()),
        expiresAt: new Date(at.getTime() + GATEWAY_ORDER_LIFETIME_MINUTES * 60_000),
        notes: { sns_order_id: order.id, sns_profile_id: input.profileId, sns_offer: 'founding_member' },
      })
      if (checkout.providerOrderId !== order.providerOrderId) {
        log('founding_member_order_id_mismatch', { orderId: order.id })
      }
      await transaction((client) => attachLifetimeProviderSession(client, { orderId: order.id, providerSessionId: checkout.providerSessionId }))
      return { orderId: order.id, client: checkout.client, amountMinor: order.amountMinor, currency: order.currency }
    } catch (error) {
      await transaction((client) => releaseLifetimeHold(client, { orderId: order.id, release: 'failed', reason: 'provider_order_failed' }))
      if (error instanceof PaymentProviderError && error.status === 400 && /phone/i.test(error.providerMessage ?? '')) {
        throw new CustomerPhoneRejectedError()
      }
      log('founding_member_order_create_failed', {
        orderId: order.id,
        message: error instanceof PaymentProviderError ? `${error.code}:${error.status ?? ''}` : error instanceof Error ? error.name : null,
      })
      throw new PaymentGatewayUnavailableError()
    }
  }

  /** Starts access and issues the invoice inside `client`. 'finishing' when a Cashfree auto-pay must be stopped first. */
  async function grantInside(client: Client, orderId: string, actor: LifetimeActor): Promise<'active' | 'finishing'> {
    try {
      await grantLifetimeAccess(client, { orderId, now: now(), actor })
    } catch (error) {
      if (error instanceof LifetimeCurrentPlanError) return 'finishing'
      throw error
    }
    await withTaxSavepoint(client, 'lifetime_invoice', () => issueInvoiceForLifetimeOrder(client, orderId))
    return 'active'
  }

  /**
   * For a paid order that is kept but has no access yet: stops the member's auto-pay at Cashfree, then grants. Never
   * throws; a failure leaves the order waiting for the next try.
   */
  async function finishAccess(orderId: string): Promise<'active' | 'finishing'> {
    try {
      const order = await transaction((client) => findLifetimeOrderById(client, orderId))
      if (!order || order.status !== 'paid' || order.refundDueReason || !order.profileId) return 'finishing'
      if (order.accessGrantedAt) return 'active'
      await deps.stopAutoPay(order.profileId)
      const state = await transaction((client) => grantInside(client, orderId, { type: 'system' }))
      if (state === 'finishing') log('founding_member_handover_waiting', { orderId, reason: 'auto_pay_still_current' })
      else await afterLifetimeStarted(order.profileId, orderId)
      return state
    } catch (error) {
      log('founding_member_handover_failed', { orderId, message: error instanceof Error ? error.name : null })
      return 'finishing'
    }
  }

  /**
   * Records a successful payment inside `client` and works out what must follow once it commits: nothing, stopping
   * an auto-pay and granting, or returning the payment.
   */
  async function applyPayment(
    client: Client,
    order: LifetimeOrder,
    payment: { providerPaymentId: string; amountMinor: number; paidAt: Date },
    actor: LifetimeActor,
  ): Promise<{ state: FoundingCheckoutOutcome['state']; afterCommit?: () => Promise<void> }> {
    const outcome = await markLifetimeOrderPaid(client, {
      orderId: order.id,
      providerPaymentId: payment.providerPaymentId,
      paidAmountMinor: payment.amountMinor,
      paidAt: payment.paidAt,
      now: now(),
      actor,
    })
    if (outcome.kind === 'other_payment') {
      await recordLifetimeSecondPayment(client, { orderId: order.id, providerPaymentId: payment.providerPaymentId, amountMinor: payment.amountMinor })
      log('founding_member_second_payment', { orderId: order.id })
      return { state: stateOf(outcome.order) }
    }
    const current = outcome.order
    if (outcome.kind === 'refund_due' || (current.refundDueReason && !current.refundStatus)) {
      const reason = current.refundDueReason ?? 'refund_due'
      return { state: 'refund_due', afterCommit: async () => { await refundIfDue(current.id, reason) } }
    }
    if (current.status !== 'paid' || current.refundDueReason) return { state: stateOf(current) }
    if (current.accessGrantedAt) return { state: stateOf(current) }
    const state = await grantInside(client, current.id, actor)
    return state === 'active'
      ? { state, afterCommit: async () => { await afterLifetimeStarted(current.profileId, current.id) } }
      : { state, afterCommit: async () => { await finishAccess(current.id) } }
  }

  function stateOf(order: LifetimeOrder): FoundingCheckoutOutcome['state'] {
    if (order.status === 'refunded') return 'refunded'
    if (order.status === 'paid') {
      if (order.refundStatus === 'requested' || order.refundStatus === 'pending') return 'refund_pending'
      if (order.refundDueReason) return 'refund_due'
      return order.accessGrantedAt && !order.accessRevokedAt ? 'active' : 'finishing'
    }
    if (order.status === 'created') return 'not_paid'
    return 'expired'
  }

  /** Returns a payment that cannot be kept. Never throws: a failure is logged and an admin can refund from the list. */
  async function refundIfDue(orderId: string, reason: string) {
    try {
      await refund({ orderId, actor: { type: 'system' }, reason })
    } catch (error) {
      log('founding_member_auto_refund_failed', { orderId, reason, message: error instanceof Error ? error.name : null })
    }
  }

  /**
   * A full refund through Cashfree. The order is marked 'requested' first, so a double click cannot refund twice.
   * Access, the place and the badge end only once Cashfree confirms (here, or by the refund webhook); a pending refund
   * keeps access until then. memberProfileId: the member's own request, which must be within the refund window.
   */
  async function refund(input: { orderId: string; actor: LifetimeActor; reason: string; memberProfileId?: string | null }): Promise<FoundingRefundOutcome> {
    const gateway = await cashfree()
    const requested = await transaction((client) => requestLifetimeRefund(client, {
      orderId: input.orderId,
      actor: input.actor,
      reason: input.reason,
      now: now(),
      memberProfileId: input.memberProfileId,
    }))
    const order = requested.order
    let result
    try {
      result = await gateway.refund({
        providerOrderId: order.providerOrderId,
        providerPaymentId: order.providerPaymentId!,
        amountMinor: requested.amountMinor,
        currency: FOUNDING_MEMBER_CURRENCY,
        refundId: refundIdFor(order.id, requested.attempt),
        note: 'Sea N Shore Founding Member refund',
      })
    } catch (error) {
      await transaction((client) => recordLifetimeRefundResult(client, {
        orderId: order.id,
        status: 'failed',
        reason: error instanceof PaymentProviderError ? error.code : 'refund_request_failed',
        actor: input.actor,
      }))
      log('founding_member_refund_failed', { orderId: order.id, message: error instanceof PaymentProviderError ? `${error.code}:${error.status ?? ''}` : null })
      throw new RefundFailedError(null)
    }
    if (result.status === 'failed') {
      await transaction((client) => recordLifetimeRefundResult(client, { orderId: order.id, status: 'failed', providerRefundId: result.providerRefundId, reason: 'gateway_rejected', actor: input.actor }))
      throw new RefundFailedError(null)
    }
    if (result.status === 'pending') {
      const pending = await transaction((client) => recordLifetimeRefundResult(client, { orderId: order.id, status: 'pending', providerRefundId: result.providerRefundId, actor: input.actor }))
      return { state: 'refund_pending', order: pending.order }
    }
    const refunded = await transaction(async (client) => {
      const done = await markLifetimeOrderRefunded(client, { orderId: order.id, providerRefundId: result.providerRefundId, now: now(), reason: input.reason, actor: input.actor })
      await withTaxSavepoint(client, 'lifetime_credit_note', () => issueCreditNoteForLifetimeOrder(client, order.id, { reason: 'Founding Member plan refunded', at: now() }))
      return done.order
    })
    return { state: 'refunded', order: refunded }
  }

  /** Asks Cashfree about an order, server to server, and applies the answer. The browser's word never counts. */
  async function confirmOrder(order: LifetimeOrder, proof?: CheckoutProof): Promise<FoundingCheckoutOutcome> {
    if (order.status === 'paid' || order.status === 'refunded') {
      if (order.status === 'paid' && !order.accessGrantedAt && !order.refundDueReason && !order.refundStatus) {
        const state = await finishAccess(order.id)
        const fresh = await transaction((client) => findLifetimeOrderById(client, order.id))
        return { state, order: fresh ?? order }
      }
      return { state: stateOf(order), order } as FoundingCheckoutOutcome
    }
    const gateway = await cashfree()
    const confirmation = await gateway.confirmOrder(order.providerOrderId, proof)
    if (confirmation.status === 'paid' && confirmation.providerPaymentId && confirmation.amountMinor !== null) {
      const step = await transaction((client) => applyPayment(client, order, {
        providerPaymentId: confirmation.providerPaymentId!,
        amountMinor: confirmation.amountMinor!,
        paidAt: now(),
      }, { type: 'provider' }))
      if (step.afterCommit) await step.afterCommit()
      const fresh = (await transaction((client) => findLifetimeOrderById(client, order.id))) ?? order
      return { state: stateOf(fresh), order: fresh } as FoundingCheckoutOutcome
    }
    if (confirmation.status === 'cancelled') {
      const released = await transaction((client) => releaseLifetimeHold(client, { orderId: order.id, release: 'expired', reason: 'checkout_expired' }))
      return { state: released.order.status === 'paid' ? stateOf(released.order) : 'expired', order: released.order } as FoundingCheckoutOutcome
    }
    if (confirmation.status === 'failed') return { state: 'failed', order, message: confirmation.failureMessage }
    if (confirmation.lastAttempt === 'processing') return { state: 'processing', order }
    return { state: 'not_paid', order }
  }

  /** The member's browser says checkout finished (on the Plan & billing or pricing page). */
  async function confirmCheckout(input: { profileId: string; orderId: string; proof?: CheckoutProof }) {
    const order = await transaction((client) => findLifetimeOrderForProfile(client, { profileId: input.profileId, orderId: input.orderId }))
    return order ? confirmOrder(order, input.proof) : null
  }

  /** Return page: the member came back from Cashfree with the "pln_" order id. */
  async function confirmByProviderOrderId(input: { profileId: string; providerOrderId: string }) {
    const order = await transaction((client) => findLifetimeOrderForProfile(client, { profileId: input.profileId, providerOrderId: input.providerOrderId }))
    return order ? confirmOrder(order) : null
  }

  /** A verified Cashfree webhook event about a "pln_" order, inside the webhook's transaction `tx`. Idempotent. */
  async function applyGatewayEvent(tx: DatabaseQueryClient, event: GatewayOrderEvent): Promise<OrderHandlerResult> {
    const order = await findLifetimeOrderByProviderOrderId(tx, event.providerOrderId)
    if (!order) return { handled: false, reason: 'order_unknown' }
    const revalidatePaths = [...FOUNDING_MEMBER_PATHS]

    if (event.kind === 'payment_succeeded') {
      if (event.amountMinor === null) return { handled: false, reason: 'amount_missing' }
      const occurredAt = event.occurredAt ? new Date(event.occurredAt) : null
      const step = await applyPayment(tx, order, {
        providerPaymentId: event.providerPaymentId,
        amountMinor: event.amountMinor,
        paidAt: occurredAt && !Number.isNaN(occurredAt.getTime()) ? occurredAt : now(),
      }, { type: 'provider' })
      return { handled: true, revalidatePaths, afterCommit: step.afterCommit }
    }

    if (event.kind === 'payment_failed') {
      await recordLifetimeAttemptFailure(tx, { orderId: order.id, reason: event.reason, dropped: event.dropped })
      return { handled: true, revalidatePaths }
    }

    // refund_updated
    if (order.status === 'refunded') return { handled: true, revalidatePaths }
    if (order.status !== 'paid') return { handled: false, reason: 'order_not_paid' }
    if (event.amountMinor !== null && order.paidAmountMinor !== null && event.amountMinor < order.paidAmountMinor) {
      // A part refund (only possible from Cashfree's dashboard) keeps the plan; an admin decides what follows.
      log('founding_member_partial_refund', { orderId: order.id, status: event.status })
      return { handled: true, revalidatePaths }
    }
    if (event.status === 'failed') {
      await recordLifetimeRefundResult(tx, { orderId: order.id, status: 'failed', providerRefundId: event.providerRefundId, reason: 'gateway_refund_failed' })
    } else if (event.status === 'pending') {
      await recordLifetimeRefundResult(tx, { orderId: order.id, status: 'pending', providerRefundId: event.providerRefundId })
    } else {
      await markLifetimeOrderRefunded(tx, { orderId: order.id, providerRefundId: event.providerRefundId, now: now() })
      await withTaxSavepoint(tx, 'lifetime_credit_note', () => issueCreditNoteForLifetimeOrder(tx, order.id, { reason: 'Founding Member plan refunded', at: now() }))
    }
    return { handled: true, revalidatePaths }
  }

  /**
   * Paid orders still waiting for access (a stopped auto-pay that failed), tried again. Run every hour by the billing job
   * (subscription-service runSweep) and by the admin "Finish". Nothing to do before migration 0118.
   */
  async function finishWaitingOrders(limit = 10) {
    const waiting = await transaction(async (client) => (await lifetimeOrdersReady(client)) ? listLifetimeOrdersAwaitingAccess(client, limit) : [])
    let started = 0
    for (const order of waiting) {
      if ((await finishAccess(order.id)) === 'active') started += 1
    }
    return { checked: waiting.length, started }
  }

  return {
    startCheckout,
    confirmCheckout,
    confirmByProviderOrderId,
    applyGatewayEvent,
    refund,
    finishAccess,
    finishWaitingOrders,
  }
}

export type FoundingMemberService = ReturnType<typeof createFoundingMemberService>
