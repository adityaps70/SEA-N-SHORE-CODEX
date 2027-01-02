import { createHash } from 'node:crypto'
import { CASHFREE_API_VERSION, CASHFREE_PG_BASE_URLS, cashfreeCustomerPhone } from '@/features/payments/cashfree'
import type { CashfreeConfig } from '@/features/payments/cashfree-config'
import { decimalAmountToMinor, minorToDecimalAmount } from '@/features/payments/currency'
import { PaymentProviderError } from '@/features/payments/types'
import type { BillingInterval } from './plans'

/**
 * Cashfree Subscriptions over plain HTTPS (no SDK), inside the Payment Gateway API: same
 * /pg base URL, PG keys and pinned x-api-version as features/payments/cashfree.ts.
 * Reference: /home/claude/brief5/cashfree-api.txt section 2.
 *   POST /plans                              create a PERIODIC plan (once per plan_prices row), or the ON_DEMAND
 *                                            plan of a 1–99% coupon checkout (Plan coupons, Part B)
 *   POST /subscriptions                      create a subscription -> subscription_session_id
 *   GET  /subscriptions/{id}                 status (the only proof we accept besides webhooks)
 *   POST /subscriptions/{id}/manage          CANCEL
 *   POST /subscriptions/{id}/payments/{payment_id}/manage
 *                                            CANCEL one pending payment ("Manage a Single Payment"; owner 13 Dec)
 *   POST /subscriptions/pay                  raise a charge (a 'merchant' checkout, or global charge mode = merchant)
 *   GET  /subscriptions/{id}/payments        payments for a mandate [path unconfirmed; tolerated]
 * Amounts: integer paise here, rupees with 2 decimals on the wire (currency.ts).
 */

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

const REQUEST_TIMEOUT_MS = 15_000

export type CashfreeSubscriptionStatus =
  | 'INITIALIZED'
  | 'BANK_APPROVAL_PENDING'
  | 'ACTIVE'
  | 'ON_HOLD'
  | 'PAUSED'
  | 'COMPLETED'
  | 'CUSTOMER_CANCELLED'
  | 'CUSTOMER_PAUSED'
  | 'EXPIRED'
  | 'LINK_EXPIRED'
  | 'CARD_EXPIRED'
  | 'CANCELLED'

export type CashfreeSubscription = {
  subscriptionId: string
  cfSubscriptionId: string | null
  sessionId: string | null
  status: string
  nextScheduleDate: string | null
  firstChargeTime: string | null
  /** upi | card | enach | pnach, when Cashfree says which one the customer used. */
  paymentMethod: string | null
  authorizationStatus: string | null
}

export type CashfreeSubscriptionPayment = {
  paymentId: string | null
  cfPaymentId: string | null
  paymentType: 'AUTH' | 'CHARGE'
  status: string
  amountMinor: number | null
  currency: string | null
  scheduledFor: string | null
  /** When the payment request (and its pre-debit notice) was created: a day or two before the debit. */
  initiatedAt: string | null
  /**
   * When the debit completed, if Cashfree sends `payment_completion_time` (its name on payment-gateway payments,
   * src/features/payments/cashfree.ts). The subscription payloads seen so far do not carry it; the ledger then uses the
   * webhook's event_time (subscription-ledger.ts chargedAt).
   */
  completedAt: string | null
  failureReason: string | null
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function text(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Cashfree ISO 8601 time in UTC, whole seconds. */
export function cashfreeTime(date: Date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** Cashfree PERIODIC plans: `plan_intervals` of `plan_interval_type` (six months = 6 × MONTH). */
const CASHFREE_INTERVALS: Record<BillingInterval, { intervals: number; type: 'DAY' | 'MONTH' | 'YEAR' }> = {
  month: { intervals: 1, type: 'MONTH' },
  half_year: { intervals: 6, type: 'MONTH' },
  year: { intervals: 1, type: 'YEAR' },
  // Owner (2 Dec): admin-only daily test prices. Sandbox check: Cashfree's PERIODIC plans accept plan_interval_type
  // DAY (a test price used WITH a 1–99% coupon is ON_DEMAND instead and never reaches this mapping).
  day: { intervals: 1, type: 'DAY' },
}

/**
 * The smallest mandate authorisation Cashfree allows, in rupees, refunded after approval.
 * Used whenever a first charge date is sent (a free trial, a plan that starts when the current one ends, and from
 * 31 Dec a plain purchase, charged T+1..T+4): nobody pays the plan price before that date.
 */
export const MANDATE_AUTHORIZATION_RUPEES = 1

/** "upi" from "upi", {upi:{…}}, "UPI_AUTOPAY", "enach", "card"… */
export function normalizePaymentMethod(value: unknown): string | null {
  const raw = typeof value === 'string' ? value : Object.keys(record(value))[0] ?? null
  if (!raw) return null
  const lower = raw.toLowerCase()
  if (lower.includes('upi')) return 'upi'
  if (lower.includes('pnach') || lower.includes('physical')) return 'pnach'
  if (lower.includes('nach') || lower.includes('mandate') || lower.includes('bank')) return 'enach'
  if (lower.includes('card')) return 'card'
  return lower.slice(0, 40)
}

export function mapCashfreeSubscription(value: unknown): CashfreeSubscription {
  const body = record(value)
  // Webhooks wrap the entity in subscription_details; the API returns it flat.
  const details = { ...body, ...record(body.subscription_details) }
  const subscriptionId = text(details.subscription_id)
  const status = text(details.subscription_status)
  if (!subscriptionId || !status) throw new PaymentProviderError('provider_response_invalid')
  const authorization = { ...record(body.authorisation_details), ...record(body.authorization_details) }
  return {
    subscriptionId,
    cfSubscriptionId: text(details.cf_subscription_id),
    sessionId: text(details.subscription_session_id),
    status,
    nextScheduleDate: text(details.next_schedule_date),
    firstChargeTime: text(details.subscription_first_charge_time),
    paymentMethod: normalizePaymentMethod(authorization.payment_method ?? authorization.payment_group),
    authorizationStatus: text(authorization.authorization_status),
  }
}

export function mapCashfreeSubscriptionPayment(value: unknown): CashfreeSubscriptionPayment | null {
  const payment = record(value)
  const cfPaymentId = text(payment.cf_payment_id)
  const paymentId = text(payment.payment_id)
  const status = text(payment.payment_status)
  if ((!cfPaymentId && !paymentId) || !status) return null
  const type = text(payment.payment_type)?.toUpperCase()
  const failure = record(payment.failure_details)
  return {
    paymentId,
    cfPaymentId,
    paymentType: type === 'AUTH' ? 'AUTH' : 'CHARGE',
    status: status.toUpperCase(),
    amountMinor: decimalAmountToMinor(payment.payment_amount),
    currency: text(payment.payment_currency),
    scheduledFor: text(payment.payment_schedule_date),
    initiatedAt: text(payment.payment_initiated_date) ?? text(payment.payment_time),
    completedAt: text(payment.payment_completion_time),
    failureReason: text(failure.failure_reason) ?? text(payment.failure_reason) ?? text(payment.payment_message),
  }
}

/**
 * A failed Cashfree Subscriptions call, with what Cashfree said about it. Never carries
 * request headers or keys: only the HTTP status and Cashfree's own error code, type and message.
 */
export class CashfreeSubscriptionsError extends PaymentProviderError {
  constructor(
    status: number,
    providerMessage: string | null,
    readonly providerCode: string | null,
    readonly providerType: string | null,
  ) {
    super('provider_request_failed', status, providerMessage)
    this.name = 'CashfreeSubscriptionsError'
  }
}

/**
 * Cashfree's answer when the merchant account does not have the Subscriptions product
 * switched on yet (e.g. "Profile is inactive", "Subscription is not enabled for this
 * merchant"). Checkout cannot work until Cashfree activates it, so the member sees a
 * setup message rather than a retry hint.
 */
const SUBSCRIPTIONS_NOT_ENABLED = /profile is inactive|inactive profile|not (?:been )?activated|not (?:been )?enabled|feature[_ ]not[_ ]enabled|product[_ ]not[_ ]activ|not activ(?:e|ated) for (?:this )?(?:merchant|account)/i

export function isSubscriptionsNotEnabledError(error: unknown) {
  if (!(error instanceof PaymentProviderError) || error.code !== 'provider_request_failed') return false
  const parts = [error.providerMessage]
  if (error instanceof CashfreeSubscriptionsError) parts.push(error.providerCode, error.providerType)
  return parts.some((part) => typeof part === 'string' && SUBSCRIPTIONS_NOT_ENABLED.test(part))
}

/** Safe fields to log about a failed Cashfree call (no keys, no customer details). */
export function cashfreeErrorDetails(error: unknown) {
  if (!(error instanceof PaymentProviderError)) return { message: error instanceof Error ? error.message : null }
  return {
    error: error.code,
    httpStatus: error.status,
    cashfreeCode: error instanceof CashfreeSubscriptionsError ? error.providerCode : null,
    cashfreeType: error instanceof CashfreeSubscriptionsError ? error.providerType : null,
    cashfreeMessage: error.providerMessage,
  }
}

/** "/subscriptions/snss_abc/manage" -> "/subscriptions/:id/manage", for logs (a payment id too). */
function endpointLabel(path: string) {
  return path.replace(/^\/subscriptions\/(?!pay$)[^/]+/, '/subscriptions/:id').replace(/\/payments\/[^/]+\/manage$/, '/payments/:paymentId/manage')
}

/**
 * What came of cancelling one payment (cancelSubscriptionPayment). Never thrown: 'cancelled' when Cashfree accepted it,
 * 'refused' when Cashfree answered 4xx (typically already processed, sent to the bank, or not cancellable), 'failed'
 * for an unreachable Cashfree, a 5xx or an id we refuse to send. Only ids, statuses and HTTP codes, never a message.
 */
export type CashfreePaymentCancelResult = {
  outcome: 'cancelled' | 'refused' | 'failed'
  /** Cashfree's payment_status in its answer, when it gave one. */
  status: string | null
  httpStatus: number | null
  cashfreeCode: string | null
}

/** Is this Cashfree error "that id already exists" (a retry of a create that reached Cashfree)? */
function isAlreadyExists(error: unknown) {
  if (!(error instanceof PaymentProviderError)) return false
  if (error.status === 409) return true
  return error.status === 400 && /already exist/i.test(error.providerMessage ?? '')
}

type ClientLog = (message: string, details: Record<string, unknown>) => void

/**
 * Round 2 live test (5 Dec): Cashfree refused payment_remarks "… payment 1 (coupon)" with 400 "paymentRemarks : allows
 * only alpha…" (the rest of the message was masked in our logs). Owner (6 Dec): letters and digits only, no spaces
 * either: each word starts with a capital and the words are joined ("Creator Pro payment 1 coupon" ->
 * "CreatorProPayment1Coupon").
 */
export function cashfreePaymentRemarks(remarks: string) {
  return remarks.split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('')
    .slice(0, 100)
}

/**
 * Round 2 live test (5 Dec): Cashfree answers 422 idempotency_error when one x-idempotency-key comes back with a
 * different body (a re-raise with a later date). The key is derived from the exact body: the same request repeated
 * (a timeout) reuses its key, and a request with a new date gets a new one. UUID-shaped, 36 characters.
 */
export function cashfreeIdempotencyKey(scope: string, body: unknown) {
  const hex = createHash('sha256').update(`${scope}\n${JSON.stringify(body)}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export const PAYMENT_PROVIDER_ISSUE_TAG = '[payment_provider_issue]'

/**
 * Default billing logger. A 4xx answer from Cashfree means Cashfree refused the request
 * (for example Subscriptions not activated on the merchant account yet, or a bad plan
 * field): that is a provider/setup issue, not a crash of our service. It is logged as one
 * warning line tagged [payment_provider_issue] (the deploy health check counts and prints
 * these instead of treating them as runtime errors). Network failures, timeouts and 5xx
 * answers stay console.error so the health check still flags them.
 */
export function logBillingEvent(message: string, details: Record<string, unknown> = {}) {
  const status = details.httpStatus
  if (typeof status === 'number' && status >= 400 && status < 500) {
    console.warn(PAYMENT_PROVIDER_ISSUE_TAG, JSON.stringify({ event: message, ...details }))
    return
  }
  console.error(message, details)
}

export function createCashfreeSubscriptionsClient(
  config: CashfreeConfig,
  fetchImpl: FetchLike = fetch,
  options: { log?: ClientLog } = {},
) {
  const base = CASHFREE_PG_BASE_URLS[config.environment]
  const log: ClientLog = options.log ?? logBillingEvent

  async function request(path: string, init: { method: 'GET' | 'POST'; body?: unknown; idempotencyKey?: string }) {
    let response: Response
    try {
      response = await fetchImpl(`${base}${path}`, {
        method: init.method,
        headers: {
          Accept: 'application/json',
          'x-api-version': CASHFREE_API_VERSION,
          'x-client-id': config.clientId,
          'x-client-secret': config.clientSecret,
          ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(init.idempotencyKey ? { 'x-idempotency-key': init.idempotencyKey } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        cache: 'no-store',
      })
    } catch (error) {
      log('cashfree_subscriptions_unreachable', {
        method: init.method,
        endpoint: endpointLabel(path),
        environment: config.environment,
        reason: error instanceof Error ? error.name : null,
      })
      throw new PaymentProviderError('provider_unreachable')
    }
    let payload: unknown = null
    try {
      payload = await response.json()
    } catch {
      payload = null
    }
    if (!response.ok) {
      const body = record(payload)
      const error = new CashfreeSubscriptionsError(
        response.status,
        text(body.message)?.slice(0, 300) ?? null,
        text(body.code)?.slice(0, 100) ?? null,
        text(body.type)?.slice(0, 100) ?? null,
      )
      // Only Cashfree's own error fields: never headers, keys or the request body.
      log('cashfree_subscriptions_request_failed', {
        method: init.method,
        endpoint: endpointLabel(path),
        environment: config.environment,
        ...cashfreeErrorDetails(error),
      })
      throw error
    }
    return payload
  }

  function subscriptionPath(subscriptionId: string) {
    if (!/^[A-Za-z0-9._ -]{1,250}$/.test(subscriptionId)) throw new PaymentProviderError('provider_request_failed', 400, 'subscription_id_invalid')
    return `/subscriptions/${encodeURIComponent(subscriptionId)}`
  }

  async function getSubscription(subscriptionId: string): Promise<CashfreeSubscription> {
    return mapCashfreeSubscription(await request(subscriptionPath(subscriptionId), { method: 'GET' }))
  }

  return {
    environment: config.environment,

    /**
     * Creates the PERIODIC plan for one price. Safe to repeat: an existing plan with the
     * same id counts as success (prices are immutable, so the plan never needs updating).
     * Plan coupons, Part B: `planType: 'ON_DEMAND'` creates the plan a 1–99% coupon checkout uses instead; the app
     * raises each of its charges (raiseCharge), so it has no recurring amount or interval, only a ceiling.
     */
    async createPlan(input: { planId: string; name: string; amountMinor: number; interval: BillingInterval; note?: string; planType?: 'PERIODIC' | 'ON_DEMAND' }) {
      if (!/^[A-Za-z0-9._-]{1,40}$/.test(input.planId)) throw new PaymentProviderError('provider_request_failed', 400, 'plan_id_invalid')
      const amount = minorToDecimalAmount(input.amountMinor)
      const body = input.planType === 'ON_DEMAND'
        ? {
            plan_id: input.planId,
            plan_name: input.name.slice(0, 40),
            // Sandbox check: Cashfree accepts plan_type ON_DEMAND with only plan_max_amount (no recurring amount,
            // intervals or interval type), and lets the merchant raise charges of any amount up to it.
            plan_type: 'ON_DEMAND',
            plan_currency: 'INR',
            // Sandbox check: the ceiling is the full plan price, so the discounted payments and the full-price payments
            // after them both fit under it (the mandate's UPI/eNACH limit follows this amount).
            plan_max_amount: amount,
            ...(input.note ? { plan_note: input.note.slice(0, 200) } : {}),
          }
        : {
            plan_id: input.planId,
            plan_name: input.name.slice(0, 40),
            plan_type: 'PERIODIC',
            plan_currency: 'INR',
            plan_recurring_amount: amount,
            plan_max_amount: amount,
            plan_intervals: CASHFREE_INTERVALS[input.interval].intervals,
            plan_interval_type: CASHFREE_INTERVALS[input.interval].type,
            ...(input.note ? { plan_note: input.note.slice(0, 200) } : {}),
          }
      try {
        await request('/plans', {
          method: 'POST',
          idempotencyKey: input.planId,
          body,
        })
      } catch (error) {
        if (!isAlreadyExists(error)) throw error
      }
      return { planId: input.planId }
    },

    async createSubscription(input: {
      subscriptionId: string
      planId: string
      customer: { name: string; email: string; phoneE164: string }
      returnUrl: string | null
      /**
       * The first charge date (subscription_first_charge_time). Owner (31 Dec): always set for a PERIODIC mandate the
       * member pays for (a plain purchase gets plainPurchaseFirstChargeAt in plans.ts). Without it Cashfree does NOT
       * charge right after approval: it takes only the authorization and schedules the first charge one whole plan
       * interval later (seen in production: a yearly mandate approved on 1 Dec was first due on 1 Dec of the next
       * year). Null only for an ON_DEMAND mandate (authorizationOnly) and, unchanged, an admin-only test price.
       */
      firstChargeAt: Date | null
      paymentMethods: readonly string[]
      note: string
      tags: Record<string, string>
      /**
       * Plan coupons, Part B: an ON_DEMAND mandate the app charges itself. Approval takes only the refundable ₹1
       * authorization and nothing is scheduled at Cashfree (firstChargeAt must be null).
       */
      authorizationOnly?: boolean
    }): Promise<CashfreeSubscription> {
      const tags = Object.fromEntries(
        Object.entries(input.tags).filter(([, value]) => value).slice(0, 10).map(([key, value]) => [key, value.slice(0, 255)]),
      )
      const body = {
        subscription_id: input.subscriptionId,
        customer_details: {
          customer_name: input.customer.name.slice(0, 100),
          customer_email: input.customer.email.slice(0, 100),
          customer_phone: cashfreeCustomerPhone(input.customer.phoneE164),
        },
        plan_details: { plan_id: input.planId },
        authorization_details: {
          payment_methods: [...input.paymentMethods],
          // A first charge date is sent (free trial, plan starting later, and from 31 Dec every plain purchase): only
          // the minimum authorisation amount, refunded by Cashfree after the mandate is approved.
          // Sandbox check: an ON_DEMAND mandate (Part B, authorizationOnly) is set up with the same refundable ₹1
          // authorization and no subscription_first_charge_time; the app raises the first charge after approval.
          ...(input.firstChargeAt || input.authorizationOnly ? { authorization_amount: MANDATE_AUTHORIZATION_RUPEES, authorization_amount_refund: true } : {}),
        },
        subscription_meta: {
          ...(input.returnUrl ? { return_url: input.returnUrl.slice(0, 250) } : {}),
          notification_channel: ['EMAIL', 'SMS'],
        },
        ...(input.firstChargeAt && !input.authorizationOnly ? { subscription_first_charge_time: cashfreeTime(input.firstChargeAt) } : {}),
        subscription_note: input.note.slice(0, 200),
        ...(Object.keys(tags).length ? { subscription_tags: tags } : {}),
      }
      let subscription: CashfreeSubscription
      try {
        subscription = mapCashfreeSubscription(await request('/subscriptions', { method: 'POST', body, idempotencyKey: input.subscriptionId }))
      } catch (error) {
        if (!isAlreadyExists(error)) throw error
        subscription = await getSubscription(input.subscriptionId)
      }
      if (subscription.subscriptionId !== input.subscriptionId) throw new PaymentProviderError('provider_response_invalid')
      return subscription
    },

    getSubscription,

    /**
     * Stops the mandate at Cashfree. Already-cancelled counts as success.
     * Sandbox check: cancelling an ON_DEMAND mandate (Part B) also stops a charge the app already raised for a later
     * date; if not, a late charge is kept for a refund review by the ledger (charge_on_replaced / closed mandate).
     */
    async cancelSubscription(subscriptionId: string): Promise<CashfreeSubscription | null> {
      try {
        return mapCashfreeSubscription(await request(`${subscriptionPath(subscriptionId)}/manage`, {
          method: 'POST',
          body: { subscription_id: subscriptionId, action: 'CANCEL' },
        }))
      } catch (error) {
        if (error instanceof PaymentProviderError && error.status === 400 && /cancel/i.test(error.providerMessage ?? '')) {
          const current = await getSubscription(subscriptionId)
          if (current.status === 'CANCELLED' || current.status === 'CUSTOMER_CANCELLED' || current.status === 'COMPLETED' || current.status === 'EXPIRED') return current
        }
        throw error
      }
    },

    /**
     * Owner (13 Dec): best-effort cancel of one INITIALIZED / PENDING payment of a mandate, through Cashfree's "Manage a
     * Single Payment" API (POST /subscriptions/{subscription_id}/payments/{payment_id}/manage, action CANCEL; same
     * headers and pinned x-api-version as the mandate's manage call). `paymentId` is the payment's payment_id (the
     * merchant id we raise a charge with, else the one Cashfree lists), else its cf_payment_id. Never throws: a payment
     * Cashfree already processed or will not cancel comes back as 'refused' (cashfree_subscriptions_request_failed is
     * logged by request(), as for every refused call), anything else as 'failed'.
     */
    async cancelSubscriptionPayment(subscriptionId: string, paymentId: string): Promise<CashfreePaymentCancelResult> {
      let path: string
      try {
        if (!/^[A-Za-z0-9._-]{1,250}$/.test(paymentId)) throw new Error('payment_id_invalid')
        path = `${subscriptionPath(subscriptionId)}/payments/${encodeURIComponent(paymentId)}/manage`
      } catch {
        // An id outside Cashfree's alphabet is never sent.
        return { outcome: 'failed', status: null, httpStatus: null, cashfreeCode: 'id_invalid' }
      }
      try {
        const payload = record(await request(path, {
          method: 'POST',
          body: { subscription_id: subscriptionId, payment_id: paymentId, action: 'CANCEL' },
        }))
        return { outcome: 'cancelled', status: text(payload.payment_status)?.toUpperCase() ?? null, httpStatus: null, cashfreeCode: null }
      } catch (error) {
        const httpStatus = error instanceof PaymentProviderError ? error.status : null
        const cashfreeCode = error instanceof CashfreeSubscriptionsError ? error.providerCode : error instanceof PaymentProviderError ? error.code : null
        const refused = typeof httpStatus === 'number' && httpStatus >= 400 && httpStatus < 500
        return { outcome: refused ? 'refused' : 'failed', status: null, httpStatus, cashfreeCode }
      }
    },

    /**
     * Raises one renewal charge. paymentId is ours; the idempotency key follows the exact body (cashfreeIdempotencyKey).
     * Sandbox check: on an ON_DEMAND mandate (Part B) POST /subscriptions/pay takes any amount up to plan_max_amount
     * (the discounted price, then the full price), with payment_schedule_date about a day ahead for UPI's pre-debit
     * notice; Cashfree / NPCI send their own pre-debit notice for it; and Cashfree's payment webhook / payments list
     * carries this payment_id and the charged amount back.
     */
    async raiseCharge(input: { subscriptionId: string; paymentId: string; amountMinor: number; scheduleAt: Date; remarks: string }) {
      if (!/^[A-Za-z0-9_-]{3,40}$/.test(input.paymentId)) throw new PaymentProviderError('provider_request_failed', 400, 'payment_id_invalid')
      const remarks = cashfreePaymentRemarks(input.remarks)
      const body = {
        subscription_id: input.subscriptionId,
        payment_id: input.paymentId,
        payment_type: 'CHARGE',
        payment_amount: minorToDecimalAmount(input.amountMinor),
        payment_schedule_date: cashfreeTime(input.scheduleAt),
        ...(remarks ? { payment_remarks: remarks } : {}),
      }
      const payload = record(await request('/subscriptions/pay', { method: 'POST', idempotencyKey: cashfreeIdempotencyKey(input.paymentId, body), body }))
      return { cfPaymentId: text(payload.cf_payment_id), status: text(payload.payment_status) ?? 'PENDING' }
    },

    /**
     * Payments of a mandate, newest first as Cashfree returns them. The path is from the
     * docs' endpoint list but was not confirmed; a 404 means "not available" (empty list).
     */
    async listSubscriptionPayments(subscriptionId: string): Promise<CashfreeSubscriptionPayment[] | null> {
      try {
        const payload = await request(`${subscriptionPath(subscriptionId)}/payments`, { method: 'GET' })
        const list = Array.isArray(payload) ? payload : Array.isArray(record(payload).data) ? record(payload).data as unknown[] : []
        return list.map(mapCashfreeSubscriptionPayment).filter((entry): entry is CashfreeSubscriptionPayment => entry !== null)
      } catch (error) {
        if (error instanceof PaymentProviderError && (error.status === 404 || error.status === 405)) return null
        throw error
      }
    },
  }
}

export type CashfreeSubscriptionsClient = ReturnType<typeof createCashfreeSubscriptionsClient>
