import { randomUUID } from 'node:crypto'
import { withTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { verifyCashfreeSignature } from '@/features/payments/cashfree'
import { cashfreeReportingFetch } from '@/features/payments/cashfree-health'
import { loadCashfreeConfig, type CashfreeConfig } from '@/features/payments/cashfree-config'
import { loadCheckoutCustomer } from '@/features/payments/customer-contact'
import { PaymentProviderError, PaymentVerificationError, type CheckoutCustomer, type HeaderLookup } from '@/features/payments/types'
import { recordWebhookDelivery } from '@/features/payments/webhook-deliveries'
import {
  cashfreeOnDemandPlanIdFor,
  cashfreePlanIdFor,
  cashfreeSubscriptionIdFor,
  chargeAttemptFromPaymentId,
  chargePaymentIdFor,
  chargeRetryPaymentIdFor,
  SCHEDULED_START_MIN_MS,
  siteUrlFromEnvironment,
  subscriptionChargeMode,
  subscriptionPaymentMethods,
  type SubscriptionChargeMode,
} from './billing-config'
import {
  cashfreeErrorDetails,
  logBillingEvent,
  createCashfreeSubscriptionsClient,
  isSubscriptionsNotEnabledError,
  type CashfreePaymentCancelResult,
  type CashfreeSubscription,
  type CashfreeSubscriptionsClient,
} from './cashfree-subscriptions'
import { chargeNoticeEmail, createChargeNoticeMailer, type ChargeNoticeMailer } from './charge-notice'
import { setupConfirmationEmail } from './setup-confirmation'
import { sqlCouponGate, type CouponGate } from './plan-coupon-repository'
import {
  chargeAmountForCycle,
  couponDiscountIsEmpty,
  couponRefusalAt,
  couponTerms,
  hasStoredDiscount,
  normalisePlanCouponCode,
  type CouponRefusal,
  type CouponTerms,
  type PlanCoupon,
} from './plan-coupons'
import { siteSettingsRepository } from '@/features/site-settings/repository'
import type { PlanTrials2027 } from '@/features/site-settings/schemas'
import { syncPlanContentVisibility } from './plan-visibility'
import { INTERVAL_LABELS, PLAN_LABELS, planForSubject, plainPurchaseFirstChargeAt, type BillingInterval, type BillingSubject, type PaidPlanCode } from './plans'
import { applyCancellation, applyMandatePayment, applyMandateUpdate, closeOpenMandatesForLifetimePlan, expireAllLapsedAccess, MANDATE_OVER_AT_CASHFREE, paymentListTime, recordEarlierPaymentNotKept, setAsideForEarlierPayment } from './subscription-ledger'
import { subscriptionRepository, type SubscriptionRepository } from './subscription-repository'
import { createSqlBillingStore } from './subscription-store'
import { BILLING_ATTENTION_LOG, CLOSED_CHECKOUT_STATUSES, isSetAsideForEarlierPayment, LIFETIME_PLAN_MANDATE_CANCEL_FAILED, LIFETIME_PLAN_MANDATE_CLOSED, OPEN_CHECKOUT_STATUSES, TRIAL_BILLING_PROVIDER, type BillingStore, type CheckoutRecord, type LedgerFollowUp, type LedgerResult, type PaymentRecord } from './subscription-types'
import { parseSubscriptionWebhook } from './subscription-webhook'
import { runTrialSweep } from './trial-service'
import { loadPlanTrialSettings, subjectOutsideIndia as defaultSubjectOutsideIndia } from './trial-offer'
import { TrialNotAvailableError, trialEligibility, trialOffer } from './trials'
import { currentSiteOrigin } from '@/lib/site-url-request'
import { foundingOrderBlockingPlanCheckout } from './founding-member-repository'

export class BillingNotConfiguredError extends Error {
  constructor() { super('billing_not_configured'); this.name = 'BillingNotConfiguredError' }
}
export class PlanPriceUnavailableError extends Error {
  constructor() { super('plan_price_unavailable'); this.name = 'PlanPriceUnavailableError' }
}
/** The subject already has this plan on auto-renew, or a plan that checkout cannot extend. */
export class AlreadySubscribedError extends Error {
  constructor(readonly code: 'same_plan_renewing' | 'open_ended_plan') { super(code); this.name = 'AlreadySubscribedError' }
}
/**
 * Owner (31 Dec): a new auto-pay replacing the member's current one is refused while the current auto-pay may still
 * take a payment, so nobody is ever charged twice. payment_due: the current plan's next payment is due within 3 days
 * (change the plan once it has gone through). payment_in_progress: a payment on the current
 * auto-pay is still being processed (here or at Cashfree). payment_unconfirmed: Cashfree could not be asked.
 */
export class PlanChangeNotNowError extends Error {
  constructor(readonly code: 'payment_due' | 'payment_in_progress' | 'payment_unconfirmed') { super(code); this.name = 'PlanChangeNotNowError' }
}

/**
 * Owner (31 Dec, after review): a new auto-pay replacing the current auto-renewing one is refused while that one's next
 * payment is due within 3 days: once Cashfree has sent its pre-debit notice it may not be able to stop that payment.
 */
export const REPLACEMENT_PAYMENT_DUE_WINDOW_MS = 3 * 24 * 60 * 60 * 1000
/** Owner (31 Dec): how long a started, unfinished new setup holds the old mandate's retry (an abandoned one stops holding). */
const OPEN_REPLACEMENT_WINDOW_MS = 2 * 24 * 60 * 60 * 1000

/** Cashfree payment statuses that are final: anything else on a listed charge is still being processed. */
const FINAL_CASHFREE_PAYMENT_STATUSES = ['SUCCESS', 'FAILED', 'CANCELLED', 'VOID']
/** Cashfree needs a mobile number and an email for the mandate. */
export class ContactDetailsRequiredError extends Error {
  constructor(readonly missing: { phone: boolean; email: boolean }, readonly invalid: { phone: boolean; email: boolean } = { phone: false, email: false }) {
    super('contact_details_required')
    this.name = 'ContactDetailsRequiredError'
  }
}
/** Plan coupons (owner 30 Nov): the code cannot be used for this checkout; nothing was set up. */
export class CouponRefusedError extends Error {
  constructor(readonly refusal: CouponRefusal) { super(`coupon_${refusal}`); this.name = 'CouponRefusedError' }
}
export class BillingGatewayError extends Error {
  constructor(
    readonly providerMessage: string | null,
    /** subscriptions_unavailable: Cashfree has not switched Subscriptions on for our account yet. */
    readonly reason: 'gateway_error' | 'subscriptions_unavailable' = 'gateway_error',
  ) {
    super('billing_gateway_error')
    this.name = 'BillingGatewayError'
  }
}

function gatewayError(error: unknown) {
  return new BillingGatewayError(
    error instanceof PaymentProviderError ? error.providerMessage : null,
    isSubscriptionsNotEnabledError(error) ? 'subscriptions_unavailable' : 'gateway_error',
  )
}
export class NothingToCancelError extends Error {
  constructor() { super('nothing_to_cancel'); this.name = 'NothingToCancelError' }
}
/**
 * Founding Member review (owner, 1 Jan 2027): a new Creator Pro auto-pay is refused while the member has a Founding
 * Member payment open (its Cashfree checkout may still be paid) or paid (kept, or being returned).
 */
export class FoundingMemberOrderOpenError extends Error {
  constructor(readonly code: 'open' | 'paid') { super(`founding_member_order_${code}`); this.name = 'FoundingMemberOrderOpenError' }
}

export type StartedSubscriptionCheckout = {
  checkoutId: string
  subscriptionSessionId: string
  mode: CashfreeConfig['environment']
  amountMinor: number
  interval: BillingInterval
  /** First charge date when the new plan starts at the end of the current one. */
  startsAt: string | null
  /**
   * Owner (31 Dec): a plain purchase's first charge date as sent to Cashfree (plans.ts plainPurchaseFirstChargeAt):
   * the first payment is taken on or after it. Null / absent for every other checkout.
   */
  firstChargeAt?: string | null
  /** The coupon used, if any: its label and the date its free time ends (the first payment). */
  coupon: { code: string; label: string; freeUntil: string } | null
  /** Plan coupons, Part B: 'merchant' for a 1–99% coupon checkout (the app raises each charge). */
  chargeMode?: 'auto' | 'merchant'
  /** Part B: the discounted price of each of the first `couponPayments` payments. */
  couponAmountMinor?: number | null
  couponPayments?: number | null
  /**
   * Auto-pay free trials (owner 10 Dec): set for a trial checkout, the free-until date fixed now. Without a free-time
   * coupon it is also the first charge date (startsAt); with one, the coupon's free time starts here.
   */
  trialUntil?: string | null
}

type RunInTransaction = <T>(fn: (client: DatabaseQueryClient) => Promise<T>) => Promise<T>
type LoadCustomer = (user: { id: string; email: string | null }, typedPhone?: string | null) => Promise<{ customer: CheckoutCustomer; invalidPhone: boolean }>

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/
/** Double clicks and page reloads reopen the same Cashfree session for this long. */
const REUSE_WINDOW_MS = 20 * 60_000
/** A browser "check status" never asks Cashfree more often than this per mandate. */
const REFRESH_MIN_INTERVAL_MS = 8_000
/** Owner (2 Dec): a failed charge on a 'merchant' mandate is retried once, about a day after it failed. */
const RETRY_AFTER_MS = 24 * 60 * 60_000
/** raw_status of a reserved charge whose raise Cashfree refused or never answered (raised again on the next run). */
const RAISE_ERROR = 'RAISE_ERROR'
/** raw_status of a reserved charge closed before it ever reached Cashfree (its mandate closed, or the grace ended). */
const NOT_RAISED = 'NOT_RAISED'
const CLOSED_PROVIDER_STATUSES = new Set(['CANCELLED', 'CUSTOMER_CANCELLED', 'COMPLETED', 'EXPIRED', 'CARD_EXPIRED'])

function parseTime(value: string | null | undefined) {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms) : null
}

function later(a: Date, b: Date | null) {
  return b && b.getTime() > a.getTime() ? b : a
}

export function returnUrlFor(siteUrl: string | null, checkoutId: string) {
  return siteUrl ? `${siteUrl}/api/billing/cashfree/return?checkout=${encodeURIComponent(checkoutId)}` : null
}

/** Cashfree payment statuses of a payment that may still be taken (cancelPendingTrialPayments). */
const PENDING_PAYMENT_STATUSES = new Set(['INITIALIZED', 'PENDING'])

/** What came of cancelling one raised charge of a closed 'merchant' mandate (cancelRaisedCharge). Ids and statuses only. */
type RaisedChargeCancel = {
  /** Our subscription_payments row. */
  id: string
  /** The id sent to Cashfree: our merchant payment id, else Cashfree's cf_payment_id (null: neither, nothing sent). */
  paymentId: string | null
  cfPaymentId: string | null
  outcome: CashfreePaymentCancelResult['outcome'] | 'skipped'
  status: string | null
  httpStatus: number | null
  cashfreeCode: string | null
  /** Our row was marked cancelled (only after Cashfree confirmed the cancel). */
  marked: boolean
}

export function createSubscriptionService(deps: {
  loadConfig?: () => Promise<CashfreeConfig | null>
  createClient?: (config: CashfreeConfig) => CashfreeSubscriptionsClient
  repository?: SubscriptionRepository
  transaction?: RunInTransaction
  storeFor?: (tx: DatabaseQueryClient) => BillingStore
  loadCustomer?: LoadCustomer
  siteUrl?: () => string | null
  /** Domain move: the origin the buyer is on, for the Cashfree return URL. */
  returnSiteUrl?: () => Promise<string | null>
  now?: () => Date
  chargeMode?: () => SubscriptionChargeMode
  paymentMethods?: () => string[]
  newId?: () => string
  log?: (message: string, details?: Record<string, unknown>) => void
  /** Hides / restores the owner's jobs, events and courses after a plan change (null = everyone). */
  syncVisibility?: (subject: BillingSubject | null) => Promise<unknown>
  /** Closes ended free trials and sends their reminders (trial-service.ts). */
  trialSweep?: (now: Date) => Promise<{ closed: number; reminders: number; failures: number }>
  /** Plan coupons (owner 30 Nov). */
  coupons?: CouponGate
  /** Plan coupons, Part B: the advance-notice email before each charge the app raises (null = no email path yet). */
  chargeNotices?: () => Promise<ChargeNoticeMailer | null>
  /** Owner (7 Dec): the "auto-pay is set up" email; the same Resend path as the charge notices unless given. */
  setupEmails?: () => Promise<ChargeNoticeMailer | null>
  /**
   * Owner (2 Dec): Admin › Billing › Coupons › "Partial-discount coupons for members" (site setting, off by default).
   * While off, a 1–99% coupon works only on an admin-only test price. A failed read counts as off.
   */
  partialDiscountsForMembers?: () => Promise<boolean>
  /** Auto-pay free trials (owner 10 Dec): the plan_trials_2027 site setting (a failed read is the default). */
  trialSettings?: () => Promise<PlanTrials2027>
  /** Auto-pay free trials: is this member / organization outside India (a failed read is India)? */
  subjectOutsideIndia?: (subject: BillingSubject) => Promise<boolean>
  /**
   * Founding Member review (1 Jan 2027): the member's Founding Member order that blocks a new Creator Pro auto-pay:
   * 'open' (may still be paid) or 'paid', else null (founding-member-repository foundingOrderBlockingPlanCheckout).
   */
  foundingMemberOrder?: (profileId: string, at: Date) => Promise<'open' | 'paid' | null>
  /**
   * Founding Member review (1 Jan 2027): the hourly billing job also finishes paid Founding Member orders still waiting
   * for their lifetime access (founding-member-service finishWaitingOrders).
   */
  finishFoundingMemberOrders?: () => Promise<{ checked: number; started: number }>
} = {}) {
  const loadConfig = deps.loadConfig ?? (() => loadCashfreeConfig())
  const createClient = deps.createClient ?? ((config: CashfreeConfig) => createCashfreeSubscriptionsClient(config, cashfreeReportingFetch('pg')))
  const repository = deps.repository ?? subscriptionRepository
  const transaction: RunInTransaction = deps.transaction ?? withTransaction
  const storeFor = deps.storeFor ?? createSqlBillingStore
  const loadCustomer: LoadCustomer = deps.loadCustomer ?? loadCheckoutCustomer
  const siteUrl = deps.siteUrl ?? (() => siteUrlFromEnvironment())
  const returnSiteUrl = deps.returnSiteUrl ?? (async () => siteUrl())
  const now = deps.now ?? (() => new Date())
  const chargeMode = deps.chargeMode ?? (() => subscriptionChargeMode())
  const paymentMethods = deps.paymentMethods ?? (() => subscriptionPaymentMethods())
  const newId = deps.newId ?? randomUUID
  const log = deps.log ?? logBillingEvent
  const syncVisibility = deps.syncVisibility ?? ((subject: BillingSubject | null) => syncPlanContentVisibility(subject))
  const trialSweep = deps.trialSweep ?? ((at: Date) => runTrialSweep(at))
  const coupons = deps.coupons ?? sqlCouponGate
  const chargeNotices = deps.chargeNotices ?? createChargeNoticeMailer()
  const setupEmailMailer = deps.setupEmails ?? chargeNotices
  const partialDiscountsForMembers = deps.partialDiscountsForMembers
    ?? (async () => (await siteSettingsRepository.get('partial_discount_coupons')).enabledForMembers)
  const trialSettings = deps.trialSettings
  const subjectOutsideIndia = deps.subjectOutsideIndia ?? defaultSubjectOutsideIndia
  const foundingMemberOrder = deps.foundingMemberOrder ?? (async () => null)
  const finishFoundingMemberOrders = deps.finishFoundingMemberOrders ?? (async () => ({ checked: 0, started: 0 }))

  /**
   * Auto-pay free trials (owner 10 Dec): the free-until date of a trial checkout started at `at`, fixed now (it is the
   * mandate's first charge date). Refuses (TrialNotAvailableError) unless the subject is offered the auto-pay trial:
   * one trial ever, no current plan, from 1 Jan 2027 (or early access before it), and not outside India while that
   * switch is off. Shared by the checkout and the coupon preview, so the date shown is the date charged.
   */
  async function trialCheckoutUntil(subject: BillingSubject, at: Date) {
    const [settings, outsideIndia, state] = await Promise.all([
      loadPlanTrialSettings(trialSettings),
      subjectOutsideIndia(subject).catch(() => false),
      transaction(async (tx) => {
        const store = storeFor(tx)
        return { trial: await store.getTrial(subject), currentAccess: await store.getCurrentAccess(subject, at) }
      }),
    ])
    const offer = trialOffer({ subject, now: at, settings, outsideIndia, trial: state.trial, currentAccess: state.currentAccess })
    if (offer.kind === 'none') throw new TrialNotAvailableError(offer.reason)
    if (offer.kind !== 'mandate') throw new TrialNotAvailableError('mandate_not_offered')
    return offer.endsAt
  }

  /** Owner (2 Dec): a 1–99% coupon is used on a member price only once the admin switch is on (fails closed). */
  async function partialDiscountAllowed(price: { adminOnly?: boolean }) {
    if (price.adminOnly) return true
    return partialDiscountsForMembers().catch(() => false)
  }

  /**
   * Plan-gated items follow the plan: hidden when it ends, back when it is renewed. The
   * read-time rule already does this, so a failure here is logged and never blocks billing.
   */
  async function syncContent(subject: BillingSubject | null) {
    try {
      await syncVisibility(subject)
    } catch (error) {
      log('billing_plan_visibility_sync_failed', { subject: subject?.kind ?? 'all', message: error instanceof Error ? error.message : null })
    }
  }

  async function requireClient() {
    const config = await loadConfig()
    if (!config) throw new BillingNotConfiguredError()
    return { config, client: createClient(config) }
  }

  async function runFollowUps(client: CashfreeSubscriptionsClient | null, followUps: LedgerFollowUp[]) {
    for (const followUp of followUps) {
      if (followUp.kind === 'attention') {
        // Owner (31 Dec): a case for the team (the details are in the audit trail, payment_audit_events).
        log(BILLING_ATTENTION_LOG, { reason: followUp.reason, checkoutId: followUp.checkoutId })
        continue
      }
      if (!client) continue
      if (followUp.kind === 'confirm_earlier_payment') {
        await confirmEarlierPayment(client, followUp)
        continue
      }
      try {
        await client.cancelSubscription(followUp.providerSubscriptionId)
        await transaction((tx) => applyMandateUpdate(storeFor(tx), followUp.checkoutId, {
          providerStatus: 'CANCELLED', occurredAt: now(), fromApi: true,
        }, now(), { type: 'system' }))
      } catch (error) {
        // The billing job retries replaced mandates that Cashfree has not cancelled yet.
        log('billing_replaced_mandate_cancel_failed', { checkoutId: followUp.checkoutId, message: error instanceof Error ? error.message : null })
        // Founding Member review (1 Jan 2027): a mandate closed for a lifetime plan that Cashfree refuses to cancel may
        // already be over there (cancelled by the member, or a setup link that ran out): its status is read and recorded,
        // and only a mandate that can still take money is raised to the team.
        if (followUp.attention === LIFETIME_PLAN_MANDATE_CANCEL_FAILED && await overAtCashfree(client, followUp.checkoutId, followUp.providerSubscriptionId)) continue
        if (followUp.attention) {
          // Owner (31 Dec): never leave both mandates active: the team is told every time this cancel fails.
          await transaction((tx) => storeFor(tx).audit({
            actorType: 'system', actorProfileId: null, subjectType: 'subscription_checkout', subjectId: followUp.checkoutId,
            action: followUp.attention!, fromStatus: null, toStatus: null, amountMinor: null, currency: null,
            provider: 'cashfree', providerReference: followUp.providerSubscriptionId, details: { reason: 'cancel_failed' },
          })).catch(() => undefined)
          log(BILLING_ATTENTION_LOG, { reason: followUp.attention, checkoutId: followUp.checkoutId })
        }
      }
    }
  }

  /** Reads a mandate at Cashfree and records its status; true when it can take no more money. Never throws. */
  async function overAtCashfree(client: CashfreeSubscriptionsClient, checkoutId: string, providerSubscriptionId: string) {
    try {
      const subscription = await client.getSubscription(providerSubscriptionId)
      await transaction((tx) => applyMandateUpdate(storeFor(tx), checkoutId, statusUpdate(subscription), now(), { type: 'provider' }))
      return MANDATE_OVER_AT_CASHFREE.includes(subscription.status.toUpperCase())
    } catch (error) {
      log('billing_mandate_status_check_failed', { checkoutId, message: error instanceof Error ? error.message : null })
      return false
    }
  }

  /**
   * Owner (31 Dec): a new setup replacing a mandate (any plan change or "Use a different payment method") was
   * approved after the mandate it replaces took a payment. Keep the earlier mandate and set the new one aside only when
   * Cashfree confirms that payment as SUCCESS and the earlier mandate as still running; then cancel the new mandate at
   * Cashfree (retried by the billing job, raised to the team when it fails). Otherwise (a payment not final or not
   * successful, or the earlier mandate closed) the new setup goes ahead as usual and no money moves. When Cashfree can't
   * be asked, nothing is decided: the next approval report (webhook, status check, the billing job) asks again.
   */
  async function confirmEarlierPayment(client: CashfreeSubscriptionsClient, followUp: Extract<LedgerFollowUp, { kind: 'confirm_earlier_payment' }>) {
    let payments: Awaited<ReturnType<CashfreeSubscriptionsClient['listSubscriptionPayments']>>
    let earlierStatus: string
    try {
      payments = await client.listSubscriptionPayments(followUp.earlierProviderSubscriptionId)
      earlierStatus = (await client.getSubscription(followUp.earlierProviderSubscriptionId)).status.toUpperCase()
    } catch (error) {
      log('billing_earlier_payment_unconfirmed', { checkoutId: followUp.checkoutId, message: error instanceof Error ? error.message : null })
      log(BILLING_ATTENTION_LOG, { reason: 'earlier_payment_unconfirmed', checkoutId: followUp.checkoutId })
      return
    }
    const payment = payments?.find((row) => row.paymentType === 'CHARGE'
      && ((followUp.cfPaymentId && row.cfPaymentId === followUp.cfPaymentId) || (followUp.paymentId && row.paymentId === followUp.paymentId)))
    const succeeded = payment?.status.toUpperCase() === 'SUCCESS'
    const earlierRuns = earlierStatus === 'ACTIVE' || earlierStatus === 'ON_HOLD'
    if (succeeded && earlierRuns) {
      const result = await transaction((tx) => setAsideForEarlierPayment(storeFor(tx), followUp.checkoutId, now()))
      if (result) {
        await runFollowUps(client, result.followUps)
        await syncContent(result.checkout.subject)
        return
      }
    }
    const reason = !payments ? 'payments_list_unavailable' : !payment ? 'payment_not_listed' : !succeeded ? `payment_${payment.status.toLowerCase().slice(0, 30)}` : `earlier_mandate_${earlierStatus.toLowerCase().slice(0, 30)}`
    await transaction((tx) => recordEarlierPaymentNotKept(storeFor(tx), followUp.checkoutId, reason))
    if (!payments) log(BILLING_ATTENTION_LOG, { reason: 'earlier_payment_unconfirmed', checkoutId: followUp.checkoutId })
    // Approve the new setup as usual now (its first payment pays the period after the one already paid).
    await refreshCheckout(followUp.checkoutId, { force: true })
  }

  async function ensurePlan(client: CashfreeSubscriptionsClient, config: CashfreeConfig, price: Awaited<ReturnType<SubscriptionRepository['getActivePrice']>> & object) {
    const planId = cashfreePlanIdFor(price.id)
    if (price.providerPlanId === planId && price.providerEnvironment === config.environment) return planId
    await client.createPlan({
      planId,
      name: `${PLAN_LABELS[price.planCode]} ${INTERVAL_LABELS[price.interval].adjective.toLowerCase()}`,
      amountMinor: price.amountMinor,
      interval: price.interval,
      note: `Sea N Shore ${PLAN_LABELS[price.planCode]}`,
    })
    await repository.markPlanCreated(price.id, planId, config.environment)
    return planId
  }

  /**
   * Plan coupons, Part B: the ON_DEMAND plan a 1–99% coupon checkout uses (the app raises its charges), with the full
   * plan price as its ceiling. Not recorded on plan_prices (that column holds the PERIODIC plan every other checkout
   * uses); creating it again is safe, because an existing plan id counts as success.
   */
  async function ensureOnDemandPlan(client: CashfreeSubscriptionsClient, price: Awaited<ReturnType<SubscriptionRepository['getActivePrice']>> & object) {
    const planId = cashfreeOnDemandPlanIdFor(price.id)
    await client.createPlan({
      planId,
      name: `${PLAN_LABELS[price.planCode]} ${INTERVAL_LABELS[price.interval].adjective.toLowerCase()} offer`,
      amountMinor: price.amountMinor,
      interval: price.interval,
      note: `Sea N Shore ${PLAN_LABELS[price.planCode]} with a coupon`,
      planType: 'ON_DEMAND',
    })
    return planId
  }

  function statusUpdate(subscription: CashfreeSubscription) {
    return {
      providerStatus: subscription.status,
      occurredAt: now(),
      nextScheduleDate: parseTime(subscription.nextScheduleDate),
      paymentMethod: subscription.paymentMethod,
      cfSubscriptionId: subscription.cfSubscriptionId,
      authorizationStatus: subscription.authorizationStatus,
      fromApi: true,
    }
  }

  /**
   * Starts (or reopens) a mandate for a member or organization. The caller has already
   * checked the actor may buy for this subject.
   */
  async function startCheckout(input: {
    subject: BillingSubject
    actor: { id: string; email: string | null }
    interval: BillingInterval
    typedPhone?: string | null
    typedEmail?: string | null
    /** e.g. the organization name, for Cashfree's dashboard. */
    label?: string | null
    /** Plan coupons (owner 30 Nov): one code per subscription. */
    couponCode?: string | null
    /**
     * Owner (2 Dec): the actor is a signed-in platform administrator (checked by the server action), so an admin-only
     * test price may be used. Anyone else never gets one, whatever the browser sends.
     */
    allowAdminOnlyPrices?: boolean
    /**
     * Auto-pay free trials (owner 10 Dec): start the subject's free trial with this mandate. The free-until date is
     * fixed now (one month, see trialOffer) and the mandate's first charge is that date; the trial itself starts when
     * the mandate is approved. Refused (TrialNotAvailableError) when the subject is not offered the auto-pay trial.
     */
    trial?: boolean
    /**
     * Owner (31 Dec): "Use a different payment method" on the current plan: the same plan on a new mandate, also while
     * the current one is on auto-renew (then the new mandate's first payment is the day the plan is paid to, or it is
     * refused while a payment on the current one is due within 3 days or in progress). Without it, the same plan on
     * auto-renew is refused (same_plan_renewing) as before.
     */
    paymentMethodChange?: boolean
  }): Promise<StartedSubscriptionCheckout> {
    if (input.subject.kind === 'profile') {
      const founding = await foundingMemberOrder(input.subject.profileId, now())
      if (founding) throw new FoundingMemberOrderOpenError(founding)
    }
    const { config, client } = await requireClient()
    const plan = planForSubject(input.subject)
    const price = await adminAwarePrice(plan, input.interval, Boolean(input.allowAdminOnlyPrices))

    const { customer, invalidPhone } = await loadCustomer(input.actor, input.typedPhone)
    const typedEmail = input.typedEmail?.trim() || null
    const emailInvalid = Boolean(typedEmail && !EMAIL.test(typedEmail))
    const email = typedEmail && !emailInvalid ? typedEmail : customer.email
    if (invalidPhone || emailInvalid || !customer.phone || !email || !EMAIL.test(email)) {
      throw new ContactDetailsRequiredError(
        { phone: !customer.phone || invalidPhone, email: !email || !EMAIL.test(email) },
        { phone: invalidPhone, email: emailInvalid },
      )
    }

    const at = now()
    // A trial checkout never replaces a plan: the trial is only offered with no current plan.
    const trialUntil = input.trial ? await trialCheckoutUntil(input.subject, at) : null
    const schedule = trialUntil
      ? { startsAt: trialUntil, replacesCheckoutId: null, renewingPaid: false, currentPlan: false, carryOver: null, pastDue: false, mandate: null }
      : await planStart(input.subject, input.interval, at, { paymentMethodChange: Boolean(input.paymentMethodChange) })
    let startsAt = schedule.startsAt
    const replacesCheckoutId = schedule.replacesCheckoutId

    // Plan coupons (owner 30 Nov): checked first without a lock (a clear refusal before Cashfree), again under a lock
    // when the checkout is saved. The free time starts where the first payment would have been.
    const couponCode = input.couponCode ? normalisePlanCouponCode(input.couponCode) : ''
    let coupon: PlanCoupon | null = null
    let terms: CouponTerms | null = null
    if (couponCode) {
      coupon = await coupons.findByCode(couponCode)
      if (!coupon) throw new CouponRefusedError('not_found')
      const refusal = couponRefusalAt(coupon, { plan: plan, interval: input.interval, now: at }) ?? (schedule.renewingPaid ? 'not_with_plan_change' : null)
      if (refusal) throw new CouponRefusedError(refusal)
      terms = couponTerms(coupon, { interval: input.interval, base: startsAt ?? at, amountMinor: price.amountMinor })
      // Part B: at a price where the ₹1 floor leaves no discount, the code gives nothing; it is not used.
      if (couponDiscountIsEmpty(terms)) throw new CouponRefusedError('not_available_yet')
      // Owner (2 Dec): until the admin switch is on, a 1–99% coupon works only on an admin-only test price.
      if (terms.discount && !await partialDiscountAllowed(price)) throw new CouponRefusedError('not_available_yet')
      // Part A moves the first payment to the end of the free time. Part B has no free time: the first payment is when
      // an equivalent checkout's would be (now, or the end of a free trial or the current plan).
      if (!terms.discount) startsAt = terms.freeUntil
    }
    // Part B (owner 1 Dec): only a 1–99% coupon checkout is charged by the app ('merchant'); every other checkout stays on
    // Cashfree's own charging, exactly as before.
    const discount = terms?.discount ?? null
    const merchant = Boolean(discount)
    // Owner (31 Dec): a plain purchase (no trial, no coupon, no current plan, not an admin-only test price) now always
    // sends Cashfree a first charge date (T+1, T+2 after 9 PM IST; Cashfree moves it for eNACH). Without one Cashfree
    // took only the ₹1 authorization and charged a whole plan interval after approval. Trials, coupons, renewals over a
    // current plan and admin test prices are unchanged.
    const plainFirstChargeAt = !trialUntil && !coupon && !schedule.currentPlan && !startsAt && !price.adminOnly
      ? plainPurchaseFirstChargeAt(at)
      : null
    // Owner (31 Dec, second part): the same for a new auto-pay over a current plan that starts no later than a day from
    // now: a plan change whose current plan is paid to less than ~26 hours from now, and "Use a different payment
    // method" (also when the plan is past due). The first payment is at Cashfree's earliest, and never before the
    // current plan is paid to (so paid time is never cut short). Trials, coupons and admin test prices are unchanged.
    const replacementFirstChargeAt = !trialUntil && !coupon && schedule.currentPlan && !startsAt && !price.adminOnly
      ? later(plainPurchaseFirstChargeAt(at), schedule.carryOver)
      : null
    const sentFirstChargeAt = plainFirstChargeAt ?? replacementFirstChargeAt
    // Never charged twice: such a first payment comes within a day or two, so it is refused while the current auto-pay
    // could still take one (a renewal due within 3 days, or a payment still being processed here or at Cashfree).
    if (sentFirstChargeAt) {
      await refuseWhileCurrentMandateMayCharge(client, schedule, at, { askCashfree: true })
    } else if (!trialUntil && !coupon && schedule.currentPlan && schedule.renewingPaid) {
      // Owner (31 Dec, after review): any other new auto-pay that replaces the current auto-renewing one (a plan or
      // payment method change starting on the paid-to date, monthly to yearly) is refused while its next payment is due
      // within 3 days or one of its payments is being processed here. A payment that still goes through before the new
      // auto-pay is approved keeps the old one (the new one is set aside); one after it is credited (ledger).
      await refuseWhileCurrentMandateMayCharge(client, schedule, at, { askCashfree: false })
    }

    const reusable = await repository.findReusableCheckout(input.subject, price.id, config.environment, new Date(at.getTime() - REUSE_WINDOW_MS))
    if (reusable?.sessionId) {
      // A double click or a reload reopens the same Cashfree session: same start, and the same coupon (or none).
      const reusableCoupon = reusable.couponFreeUntil || reusable.chargeMode === 'merchant' ? await coupons.couponIdForCheckout(reusable.id) : null
      const sameCoupon = (reusableCoupon ?? null) === (coupon?.id ?? null)
      // Auto-pay trials: a trial checkout is reused only for a trial checkout with the same free-until date (within the
      // reuse window, as it is fixed from the moment each click started); a trial and a plain checkout never mix.
      const sameTrial = trialUntil
        ? Boolean(reusable.trialUntil && Math.abs(Date.parse(reusable.trialUntil) - trialUntil.getTime()) <= REUSE_WINDOW_MS)
        : !reusable.trialUntil
      const sameStart = (coupon && !discount) || trialUntil
        ? Boolean(reusable.startsAt && startsAt && Math.abs(Date.parse(reusable.startsAt) - startsAt.getTime()) <= REUSE_WINDOW_MS)
        : (reusable.startsAt ?? null) === (startsAt?.toISOString() ?? null)
      const sameCharging = (reusable.chargeMode === 'merchant') === merchant
        && (!discount || (reusable.couponAmountMinor === discount.amountMinor && reusable.couponPayments === discount.payments))
      // Owner (31 Dec): a plain purchase reopens only a checkout that was itself created with a first charge date (never
      // one from before the fix), while that date is still ahead.
      const reusableFirstCharge = parseTime(reusable.nextChargeAt)
      const sameFirstCharge = sentFirstChargeAt
        ? Boolean(reusableFirstCharge && reusableFirstCharge.getTime() > at.getTime())
        : !reusable.nextChargeAt
      if (sameCoupon && sameTrial && sameStart && sameCharging && sameFirstCharge) {
        return {
          checkoutId: reusable.id, subscriptionSessionId: reusable.sessionId, mode: config.environment, amountMinor: reusable.amountMinor,
          interval: reusable.interval, startsAt: reusable.startsAt,
          ...(sentFirstChargeAt ? { firstChargeAt: reusable.nextChargeAt } : {}),
          coupon: coupon && reusable.couponFreeUntil
            ? { code: coupon.code, label: terms!.label, freeUntil: reusable.couponFreeUntil }
            : coupon && discount ? { code: coupon.code, label: terms!.label, freeUntil: terms!.freeUntil.toISOString() } : null,
          ...(merchant ? { chargeMode: 'merchant' as const, couponAmountMinor: reusable.couponAmountMinor ?? null, couponPayments: reusable.couponPayments ?? null } : {}),
          ...(reusable.trialUntil ? { trialUntil: reusable.trialUntil } : {}),
        }
      }
    }

    let planId: string
    try {
      planId = merchant ? await ensureOnDemandPlan(client, price) : await ensurePlan(client, config, price)
    } catch (error) {
      log('billing_plan_create_failed', {
        priceId: price.id,
        plan: price.planCode,
        interval: price.interval,
        environment: config.environment,
        subscriptionsEnabled: !isSubscriptionsNotEnabledError(error),
        ...cashfreeErrorDetails(error),
      })
      throw gatewayError(error)
    }

    const checkoutId = newId()
    const providerSubscriptionId = cashfreeSubscriptionIdFor(checkoutId)
    // Saved before calling Cashfree so an early webhook always finds its mandate. With a coupon, its row is locked
    // while its uses are counted, and the use is recorded with the checkout (one coupon per subscription).
    const created = await transaction(async (tx) => {
      if (trialUntil) {
        // Checked again under the subject's lock: one trial ever, and never over a current plan.
        const store = storeFor(tx)
        await store.lockSubject(input.subject)
        const eligibility = trialEligibility({ trial: await store.getTrial(input.subject), currentAccess: await store.getCurrentAccess(input.subject, at) })
        if (!eligibility.eligible) throw new TrialNotAvailableError(eligibility.reason)
      }
      if (coupon && terms) {
        const locked = await coupons.lockByCode(tx, coupon.code)
        if (!locked) throw new CouponRefusedError('not_found')
        const refusal = await couponRefusalFor(tx, locked, input.subject, plan, input.interval, at)
        if (refusal) throw new CouponRefusedError(refusal)
      }
      const row = await storeFor(tx).insertCheckout({
        id: checkoutId,
        subject: input.subject,
        createdBy: input.actor.id,
        price,
        environment: config.environment,
        providerSubscriptionId,
        startsAt,
        replacesCheckoutId,
        couponFreeUntil: terms && !discount ? terms.freeUntil : null,
        // Part B: the discounted price is worked out once, here, and stored; the price shown, the charges raised and
        // the ledger's check all read it.
        ...(discount ? { chargeMode: 'merchant' as const, couponAmountMinor: discount.amountMinor, couponPayments: discount.payments } : {}),
        ...(trialUntil ? { trialUntil } : {}),
        ...(sentFirstChargeAt ? { firstChargeAt: sentFirstChargeAt } : {}),
      })
      if (coupon && terms) {
        await coupons.insertRedemption(tx, {
          couponId: coupon.id, checkoutId: row.id, subject: input.subject, code: coupon.code, coupon,
          baseAmountMinor: price.amountMinor, freeUntil: terms.freeUntil, createdBy: input.actor.id,
        })
      }
      return row
    })

    let subscription: CashfreeSubscription
    try {
      subscription = await client.createSubscription({
        subscriptionId: providerSubscriptionId,
        planId,
        customer: {
          name: customer.name && customer.name.trim().length >= 3 ? customer.name.trim() : 'Sea N Shore member',
          email,
          phoneE164: customer.phone,
        },
        returnUrl: returnUrlFor(await returnSiteUrl(), created.id),
        // Part B: nothing is scheduled at Cashfree on an ON_DEMAND mandate; the billing job raises the first charge when
        // it is due (after approval, or at the end of the trial or current plan) and every one after it.
        // Owner (31 Dec): a plain purchase sends its first charge date too (with the refundable ₹1 authorization).
        firstChargeAt: merchant ? null : startsAt ?? sentFirstChargeAt,
        ...(merchant ? { authorizationOnly: true } : {}),
        paymentMethods: paymentMethods(),
        note: `${PLAN_LABELS[plan]} (${INTERVAL_LABELS[input.interval].adjective.toLowerCase()})${input.label ? ` for ${input.label}` : ''}`,
        tags: { sns_checkout_id: created.id, sns_plan: plan, sns_interval: input.interval },
      })
      if (!subscription.sessionId) throw new PaymentProviderError('provider_response_invalid')
    } catch (error) {
      const providerMessage = error instanceof PaymentProviderError ? error.providerMessage : null
      await transaction(async (tx) => {
        const store = storeFor(tx)
        await store.updateCheckout(created.id, { status: 'failed', failureReason: (providerMessage ?? 'create_failed').slice(0, 500) })
        await store.audit({
          actorType: 'system', subjectType: 'subscription_checkout', subjectId: created.id, action: 'checkout_failed',
          fromStatus: 'created', toStatus: 'failed', amountMinor: created.amountMinor, currency: 'INR', provider: 'cashfree',
          providerReference: providerSubscriptionId, details: { reason: providerMessage },
        })
      })
      if (error instanceof PaymentProviderError && error.status === 400) {
        if (/phone/i.test(providerMessage ?? '')) throw new ContactDetailsRequiredError({ phone: true, email: false }, { phone: true, email: false })
        if (/email/i.test(providerMessage ?? '')) throw new ContactDetailsRequiredError({ phone: false, email: true }, { phone: false, email: true })
      }
      log('billing_subscription_create_failed', {
        checkoutId: created.id,
        environment: config.environment,
        subscriptionsEnabled: !isSubscriptionsNotEnabledError(error),
        ...cashfreeErrorDetails(error),
      })
      throw gatewayError(error)
    }

    await transaction((tx) => storeFor(tx).updateCheckout(created.id, {
      sessionId: subscription.sessionId,
      cfSubscriptionId: subscription.cfSubscriptionId,
      providerStatus: subscription.status.slice(0, 60),
    }))
    return {
      checkoutId: created.id,
      subscriptionSessionId: subscription.sessionId!,
      mode: config.environment,
      amountMinor: created.amountMinor,
      interval: created.interval,
      startsAt: created.startsAt,
      ...(sentFirstChargeAt ? { firstChargeAt: sentFirstChargeAt.toISOString() } : {}),
      coupon: coupon && terms ? { code: coupon.code, label: terms.label, freeUntil: terms.freeUntil.toISOString() } : null,
      ...(merchant ? { chargeMode: 'merchant' as const, couponAmountMinor: created.couponAmountMinor ?? null, couponPayments: created.couponPayments ?? null } : {}),
      ...(trialUntil ? { trialUntil: created.trialUntil ?? trialUntil.toISOString() } : {}),
    }
  }

  /**
   * The price a checkout uses. Owner (2 Dec): an admin-only test price (and so the daily interval) only for a platform
   * administrator; for anyone else it does not exist (refused here as well as left out by the query).
   */
  async function adminAwarePrice(plan: PaidPlanCode, interval: BillingInterval, allowAdminOnly: boolean) {
    const price = await repository.getActivePrice(plan, interval, { includeAdminOnly: allowAdminOnly })
    if (!price || (price.adminOnly && !allowAdminOnly)) throw new PlanPriceUnavailableError()
    if (price.interval === 'day' && !price.adminOnly) throw new PlanPriceUnavailableError()
    return price
  }

  /**
   * When a new mandate's first payment is due: at once, or the end of a free trial or of the current period. Shared by
   * the checkout and the coupon preview, so the date shown is the date charged.
   */
  async function planStart(subject: BillingSubject, interval: BillingInterval, at: Date, options: { paymentMethodChange?: boolean } = {}) {
    const billing = await repository.getSubjectBilling(subject, at)
    let startsAt: Date | null = null
    let replacesCheckoutId: string | null = null
    let renewingPaid = false
    let carryOver: Date | null = null
    const currentPlan = Boolean(billing.access && billing.accessIsCurrent)
    if (billing.access && billing.accessIsCurrent) {
      const { access, checkout } = billing
      const renewing = access.billingProvider === 'cashfree' && !access.cancelAtPeriodEnd && checkout && !CLOSED_CHECKOUT_STATUSES.includes(checkout.status)
      if (renewing && checkout.interval === interval && access.status !== 'past_due' && !options.paymentMethodChange) throw new AlreadySubscribedError('same_plan_renewing')
      if (!access.periodEndsAt) throw new AlreadySubscribedError('open_ended_plan')
      renewingPaid = Boolean(renewing)
      const paidThrough = parseTime(checkout?.paidThroughAt) ?? (access.billingProvider === 'cashfree' ? null : parseTime(access.periodEndsAt))
      const cancelledThrough = access.cancelAtPeriodEnd ? parseTime(access.periodEndsAt) : null
      carryOver = paidThrough ?? cancelledThrough
      if (carryOver && carryOver.getTime() - at.getTime() > SCHEDULED_START_MIN_MS) startsAt = carryOver
      // A free trial: the first charge is the day the trial ends, never earlier. When the trial has
      // less than the pre-debit notice period left, the charge waits that period out instead.
      if (access.billingProvider === TRIAL_BILLING_PROVIDER && carryOver && !startsAt) startsAt = new Date(at.getTime() + SCHEDULED_START_MIN_MS)
      replacesCheckoutId = checkout?.id ?? null
    }
    const pastDue = Boolean(currentPlan && billing.access?.status === 'past_due')
    return { startsAt, replacesCheckoutId, renewingPaid, currentPlan, carryOver, pastDue, mandate: billing.checkout ?? null }
  }

  /**
   * Owner (31 Dec): before a new auto-pay replacing the member's current one (a plan change, "Use a different payment
   * method"), make sure the current auto-pay cannot also take a payment:
   * - a renewal still on auto-renew (not past due) whose next payment is due within 3 days (owner, after review; it was
   *   ~26 hours): refused (payment_due); the member changes the plan once it has gone through;
   * - a payment on the current mandate still being processed: ours (raised or being raised), or, when the new first
   *   payment comes within a day or two (askCashfree), one Cashfree lists that is not final, or a success Cashfree has
   *   that is not recorded here yet: refused (payment_in_progress);
   * - askCashfree and Cashfree cannot be asked: refused (payment_unconfirmed), nothing set up.
   * A closed mandate (cancelled, ended, replaced, failed) takes nothing more and is not checked.
   */
  async function refuseWhileCurrentMandateMayCharge(
    client: CashfreeSubscriptionsClient,
    schedule: { renewingPaid: boolean; pastDue: boolean; carryOver: Date | null; mandate: CheckoutRecord | null },
    at: Date,
    options: { askCashfree: boolean },
  ) {
    const mandate = schedule.mandate
    if (!mandate || CLOSED_CHECKOUT_STATUSES.includes(mandate.status) || ['created', 'pending_approval'].includes(mandate.status)) return
    if (schedule.renewingPaid && !schedule.pastDue) {
      const next = parseTime(mandate.nextChargeAt) ?? schedule.carryOver
      if (next && next.getTime() <= at.getTime() + REPLACEMENT_PAYMENT_DUE_WINDOW_MS) throw new PlanChangeNotNowError('payment_due')
    }
    if (await transaction((tx) => storeFor(tx).hasChargeInFlight(mandate.id))) throw new PlanChangeNotNowError('payment_in_progress')
    if (!options.askCashfree) return
    let listed: Awaited<ReturnType<CashfreeSubscriptionsClient['listSubscriptionPayments']>>
    try {
      listed = await client.listSubscriptionPayments(mandate.providerSubscriptionId)
    } catch (error) {
      log('billing_current_mandate_unconfirmed', { checkoutId: mandate.id, reason: 'cashfree_unreachable', ...cashfreeErrorDetails(error) })
      throw new PlanChangeNotNowError('payment_unconfirmed')
    }
    if (!listed) {
      log('billing_current_mandate_unconfirmed', { checkoutId: mandate.id, reason: 'payments_list_unavailable' })
      throw new PlanChangeNotNowError('payment_unconfirmed')
    }
    for (const payment of listed) {
      if (payment.paymentType !== 'CHARGE') continue
      const status = payment.status.toUpperCase()
      if (!FINAL_CASHFREE_PAYMENT_STATUSES.includes(status)) throw new PlanChangeNotNowError('payment_in_progress')
      if (status === 'SUCCESS') {
        const recorded = await transaction((tx) => storeFor(tx).findPayment({ cfPaymentId: payment.cfPaymentId, providerPaymentId: payment.paymentId }))
        if (!recorded || recorded.status !== 'success') throw new PlanChangeNotNowError('payment_in_progress')
      }
    }
  }

  /** Everything that can refuse a coupon, read under the checkout's transaction (the coupon row is locked by then). */
  async function couponRefusalFor(tx: DatabaseQueryClient, coupon: PlanCoupon, subject: BillingSubject, plan: PaidPlanCode, interval: BillingInterval, at: Date): Promise<CouponRefusal | null> {
    const simple = couponRefusalAt(coupon, { plan, interval, now: at })
    if (simple) return simple
    const usage = await coupons.usage(tx, coupon.id, subject)
    if (coupon.usageLimit !== null && usage.total >= coupon.usageLimit) return 'used_up'
    if (coupon.perSubjectLimit !== null && usage.mine >= coupon.perSubjectLimit) return 'already_used'
    if (coupon.newSubscribersOnly && await coupons.hadPaidPlan(tx, subject, plan)) return 'new_subscribers_only'
    return null
  }

  /**
   * Plan coupons (owner 30 Nov): what a code gives before checkout, computed exactly as the checkout will (same start,
   * same free time, same plan price), so the price shown is the price charged. Changes nothing.
   */
  async function previewCoupon(input: {
    subject: BillingSubject
    interval: BillingInterval
    code: string
    allowAdminOnlyPrices?: boolean
    /** Auto-pay free trials: preview the code on a trial checkout (its free time starts where the trial ends). */
    trial?: boolean
  }): Promise<
    /** firstChargeAt: the first payment's date; null for a Part B discount charged straight after approval. */
    { ok: true; terms: CouponTerms; firstChargeAt: string | null } | { ok: false; refusal: CouponRefusal }
  > {
    const plan = planForSubject(input.subject)
    const price = await adminAwarePrice(plan, input.interval, Boolean(input.allowAdminOnlyPrices))
    const at = now()
    const code = normalisePlanCouponCode(input.code)
    const coupon = code ? await coupons.findByCode(code) : null
    if (!coupon) return { ok: false, refusal: 'not_found' }
    const trialUntil = input.trial ? await trialCheckoutUntil(input.subject, at) : null
    const schedule = trialUntil ? { startsAt: trialUntil, renewingPaid: false } : await planStart(input.subject, input.interval, at)
    if (schedule.renewingPaid) return { ok: false, refusal: 'not_with_plan_change' }
    const refusal = await transaction((tx) => couponRefusalFor(tx, coupon, input.subject, plan, input.interval, at))
    if (refusal) return { ok: false, refusal }
    const terms = couponTerms(coupon, { interval: input.interval, base: schedule.startsAt ?? at, amountMinor: price.amountMinor })
    if (couponDiscountIsEmpty(terms)) return { ok: false, refusal: 'not_available_yet' }
    if (terms.discount && !await partialDiscountAllowed(price)) return { ok: false, refusal: 'not_available_yet' }
    if (terms.discount) return { ok: true, terms, firstChargeAt: schedule.startsAt?.toISOString() ?? null }
    return { ok: true, terms, firstChargeAt: terms.freeUntil.toISOString() }
  }

  /**
   * Re-reads one mandate from Cashfree (GET /subscriptions/{id}) and applies it. Used by
   * the return route, the "check status" poll and the billing job. Never trusts the browser.
   */
  async function refreshCheckout(checkoutId: string, options: { force?: boolean } = {}): Promise<CheckoutRecord | null> {
    const checkout = await repository.getCheckout(checkoutId)
    if (!checkout) return null
    const config = await loadConfig()
    if (!config || config.environment !== checkout.environment) return checkout
    const lastChecked = parseTime(checkout.lastCheckedAt)
    if (!options.force && lastChecked && now().getTime() - lastChecked.getTime() < REFRESH_MIN_INTERVAL_MS) return checkout
    if (CLOSED_CHECKOUT_STATUSES.includes(checkout.status) && checkout.status !== 'replaced') return checkout

    const client = createClient(config)
    const subscription = await client.getSubscription(checkout.providerSubscriptionId)
    const result = await transaction((tx) => applyMandateUpdate(storeFor(tx), checkout.id, statusUpdate(subscription), now(), { type: 'provider' }))
    if (result) await runFollowUps(client, result.followUps)
    if (result?.changed) await syncContent(checkout.subject)
    return result?.checkout ?? checkout
  }

  /** Pulls a mandate's payments (billing job). Tolerates Cashfree not offering the list. */
  async function syncPayments(client: CashfreeSubscriptionsClient, checkout: CheckoutRecord) {
    const payments = await client.listSubscriptionPayments(checkout.providerSubscriptionId)
    if (!payments) return 0
    let applied = 0
    for (const payment of [...payments].reverse()) {
      if (payment.status !== 'SUCCESS' && payment.status !== 'FAILED' && payment.status !== 'CANCELLED') continue
      const result = await transaction((tx) => applyMandatePayment(storeFor(tx), checkout.id, {
        payment,
        occurredAt: paymentListTime(payment, now()),
      }, now(), { type: 'provider' }))
      if (result?.changed) applied += 1
      if (result) await runFollowUps(client, result.followUps)
    }
    return applied
  }

  /** Member (or organization admin) turns auto-renew off. Access continues to the paid-through date. */
  async function cancelAutoRenew(input: { subject: BillingSubject; actorProfileId: string; actorType?: 'member' | 'admin'; endNow?: boolean }): Promise<LedgerResult> {
    const billing = await repository.getSubjectBilling(input.subject, now())
    const checkout = billing.checkout
    if (!billing.access || !billing.accessIsCurrent || !checkout || billing.access.billingProvider !== 'cashfree') throw new NothingToCancelError()
    if (billing.access.cancelAtPeriodEnd && !input.endNow) throw new NothingToCancelError()
    return cancelCheckout(checkout, { actorProfileId: input.actorProfileId, actorType: input.actorType ?? 'member', endNow: Boolean(input.endNow) })
  }

  async function cancelCheckout(checkout: CheckoutRecord, input: { actorProfileId: string; actorType: 'member' | 'admin'; endNow: boolean }) {
    const alreadyClosed = CLOSED_CHECKOUT_STATUSES.includes(checkout.status) || CLOSED_PROVIDER_STATUSES.has(checkout.providerStatus ?? '')
    let cancelledWith: CashfreeSubscriptionsClient | null = null
    if (!alreadyClosed) {
      const { config, client } = await requireClient()
      if (config.environment !== checkout.environment) throw new BillingNotConfiguredError()
      try {
        await client.cancelSubscription(checkout.providerSubscriptionId)
      } catch (error) {
        log('billing_cancel_failed', { checkoutId: checkout.id, message: error instanceof Error ? error.message : null })
        throw new BillingGatewayError(error instanceof PaymentProviderError ? error.providerMessage : null)
      }
      cancelledWith = client
    }
    const result = await transaction((tx) => applyCancellation(storeFor(tx), checkout.id, {
      now: now(),
      actor: { type: input.actorType, profileId: input.actorProfileId },
      endNow: input.endNow,
      reason: input.actorType === 'admin' ? 'admin_cancelled' : 'member_cancelled',
    }))
    // Only after our own cancel of the mandate (never when Cashfree reported it cancelled by the customer).
    if (cancelledWith) {
      await cancelPendingTrialPayments(cancelledWith, checkout)
      if (appRaisesCharges(checkout)) await cancelRaisedCharges(cancelledWith, checkout)
    }
    if (!result) throw new NothingToCancelError()
    await syncContent(checkout.subject)
    return result
  }

  /**
   * Owner (13 Dec): Cashfree cannot reliably stop a first payment once its pre-debit notice went out, so cancelling the
   * mandate may leave that payment pending. When auto-renew is turned off (member or admin) on an auto-pay trial
   * checkout (trialUntil set) whose first payment has not succeeded yet, every CHARGE payment Cashfree lists as
   * INITIALIZED or PENDING is cancelled with "Manage a Single Payment" (client.cancelSubscriptionPayment), by its
   * payment_id (the merchant id: ours for a charge we raised), else its cf_payment_id. Best effort: it never fails the
   * cancel, and logs only ids, statuses and counts. The ₹1 AUTH payment is left alone (it is not the trial's payment).
   */
  async function cancelPendingTrialPayments(client: CashfreeSubscriptionsClient, checkout: CheckoutRecord) {
    if (!checkout.trialUntil) return
    try {
      // Nothing is charged on a trial checkout before the trial ends, so any successful charge is its first payment.
      if (await transaction((tx) => storeFor(tx).hasSuccessfulChargeAfter(checkout.id, new Date(checkout.createdAt)))) return
      const payments = await client.listSubscriptionPayments(checkout.providerSubscriptionId)
      if (!payments) {
        log('billing_trial_payment_cancel_skipped', { checkoutId: checkout.id, reason: 'payments_list_not_offered' })
        return
      }
      const charges = payments.filter((payment) => payment.paymentType === 'CHARGE')
      if (charges.some((payment) => payment.status === 'SUCCESS')) {
        log('billing_trial_payment_cancel_skipped', { checkoutId: checkout.id, reason: 'first_payment_taken' })
        return
      }
      const pending = charges.filter((payment) => PENDING_PAYMENT_STATUSES.has(payment.status))
      if (!pending.length) return
      const results: Array<{ paymentId: string; cfPaymentId: string | null; status: string; outcome: string; httpStatus: number | null; cashfreeCode: string | null }> = []
      for (const payment of pending) {
        const paymentId = payment.paymentId ?? payment.cfPaymentId
        if (!paymentId) continue
        const result = await client.cancelSubscriptionPayment(checkout.providerSubscriptionId, paymentId)
        results.push({ paymentId, cfPaymentId: payment.cfPaymentId, status: payment.status, outcome: result.outcome, httpStatus: result.httpStatus, cashfreeCode: result.cashfreeCode })
      }
      log('billing_trial_payment_cancel', {
        checkoutId: checkout.id,
        pending: pending.length,
        cancelled: results.filter((entry) => entry.outcome === 'cancelled').length,
        refused: results.filter((entry) => entry.outcome === 'refused').length,
        failed: results.filter((entry) => entry.outcome === 'failed').length,
        payments: results,
      })
    } catch (error) {
      // The error's name only: never a provider message.
      log('billing_trial_payment_cancel_failed', { checkoutId: checkout.id, message: error instanceof Error ? error.name : null })
    }
  }

  /**
   * The billing job's rule for "the app raises this checkout's renewals" (runSweep): a 'merchant' checkout (Plan coupons
   * Part B), or every checkout in global merchant charge mode (CASHFREE_SUBSCRIPTION_CHARGE_MODE=merchant). The
   * raised-charge cancel uses the same rule, so the two never disagree.
   */
  function appRaisesCharges(checkout: Pick<CheckoutRecord, 'chargeMode'>, everyMandate = chargeMode() === 'merchant') {
    return everyMandate || checkout.chargeMode === 'merchant'
  }

  /**
   * Live Cashfree test (Dec): on a mandate whose renewals the app raises (appRaisesCharges) the billing job raises each
   * charge about a day ahead, so turning auto-renew off (member or admin, ending now or not) can leave a charge we already raised
   * pending at Cashfree. After our own cancel of the mandate, every such charge (raised, still pending here, not taken)
   * is cancelled with "Manage a Single Payment" (cancelRaisedCharge). Best effort: it never fails the cancel, and logs
   * only ids, statuses and counts. A charge never raised is closed by the billing job (closeStrandedCharges).
   */
  async function cancelRaisedCharges(client: CashfreeSubscriptionsClient, checkout: CheckoutRecord) {
    try {
      const raised = (await repository.listRaisedPendingCharges(checkout.id, { merchantOnly: chargeMode() !== 'merchant' }))
        .filter((payment) => payment.checkoutId === checkout.id && isRaisedPending(payment))
      if (!raised.length) return
      const results: RaisedChargeCancel[] = []
      for (const payment of raised) results.push(await cancelRaisedCharge(client, checkout, payment, 'auto_renew_off'))
      log('billing_raised_charge_cancel', {
        checkoutId: checkout.id,
        pending: raised.length,
        cancelled: results.filter((entry) => entry.outcome === 'cancelled').length,
        refused: results.filter((entry) => entry.outcome === 'refused').length,
        failed: results.filter((entry) => entry.outcome === 'failed').length,
        payments: results,
      })
    } catch (error) {
      // The error's name only: never a provider message.
      log('billing_raised_charge_cancel_failed', { checkoutId: checkout.id, message: error instanceof Error ? error.name : null })
    }
  }

  /** A charge the app raised at Cashfree that is still pending here: not taken, and not refused or still being raised. */
  function isRaisedPending(payment: PaymentRecord) {
    return payment.paymentType === 'CHARGE' && payment.status === 'pending' && Boolean(payment.scheduledFor)
      && payment.rawStatus !== 'RAISING' && payment.rawStatus !== RAISE_ERROR
  }

  /**
   * Cancels one raised charge of a closed mandate whose renewals the app raises at Cashfree ("Manage a Single Payment", by our merchant
   * payment id, else Cashfree's cf_payment_id, as for the trial's first payment). Only when Cashfree confirms it is our
   * row marked cancelled (failure_reason `reason`), inside the subject's lock and only if it is still a raised, pending
   * charge of a closed mandate; payment history then shows it as cancelled, not charged. A refused or failed cancel
   * leaves the row pending: Cashfree's webhook (or the job's re-read of its payments) records what really happened. A
   * charge Cashfree still takes is recorded by the ledger as before (a closed mandate's charge is kept for a refund
   * review, never a new plan).
   */
  async function cancelRaisedCharge(client: CashfreeSubscriptionsClient, checkout: CheckoutRecord, payment: PaymentRecord, reason: 'auto_renew_off' | 'plan_ended'): Promise<RaisedChargeCancel> {
    const cashfreeId = payment.providerPaymentId ?? payment.cfPaymentId
    if (!cashfreeId) return { id: payment.id, paymentId: null, cfPaymentId: null, outcome: 'skipped', status: null, httpStatus: null, cashfreeCode: null, marked: false }
    const result = await client.cancelSubscriptionPayment(checkout.providerSubscriptionId, cashfreeId)
    let marked = false
    if (result.outcome === 'cancelled') {
      marked = await transaction(async (tx) => {
        const store = storeFor(tx)
        await store.lockSubject(checkout.subject)
        const current = await store.getCheckout(checkout.id)
        const row = await store.findPayment({ cfPaymentId: payment.cfPaymentId, providerPaymentId: payment.providerPaymentId })
        if (!current || !CLOSED_CHECKOUT_STATUSES.includes(current.status)) return false
        if (!row || row.id !== payment.id || row.checkoutId !== checkout.id || !isRaisedPending(row)) return false
        await store.updatePayment(row.id, { status: 'cancelled', rawStatus: (result.status ?? 'CANCELLED').slice(0, 60), failureReason: reason })
        await store.audit({
          actorType: 'system', subjectType: 'subscription_payment', subjectId: row.id, action: 'charge_cancelled',
          fromStatus: row.status, toStatus: 'cancelled', amountMinor: row.amountMinor, currency: 'INR', provider: 'cashfree',
          providerReference: row.providerPaymentId, details: { checkoutId: row.checkoutId, reason, rawStatus: row.rawStatus, checkoutStatus: current.status, scheduledFor: row.scheduledFor },
        })
        return true
      })
    }
    return { id: payment.id, paymentId: cashfreeId, cfPaymentId: payment.cfPaymentId, outcome: result.outcome, status: result.status, httpStatus: result.httpStatus, cashfreeCode: result.cashfreeCode, marked }
  }

  /**
   * The billing job's retry of cancelRaisedCharges: a raised, still-pending charge on a mandate whose renewals the app
   * raises (appRaisesCharges, the job's own rule) that is now closed (cancelled, ended, replaced), whose debit date is
   * still ahead, is cancelled at Cashfree again, at most once per run per payment. Logs only ids, statuses and counts.
   */
  async function cancelRaisedChargesOnClosedMandates(client: CashfreeSubscriptionsClient, at: Date, limit: number, environment: CheckoutRecord['environment']) {
    const result = { cancelled: 0, failures: 0 }
    const everyMandate = chargeMode() === 'merchant'
    let listed: Awaited<ReturnType<SubscriptionRepository['listRaisedChargesOnClosedMandates']>>
    try {
      listed = await repository.listRaisedChargesOnClosedMandates(at, limit, { merchantOnly: !everyMandate })
    } catch (error) {
      log('billing_raised_charges_list_failed', { message: error instanceof Error ? error.message : null })
      return { cancelled: 0, failures: 1 }
    }
    const tried = new Set<string>()
    for (const { checkout, payment } of listed) {
      if (tried.has(payment.id)) continue
      tried.add(payment.id)
      if (checkout.environment !== environment || !appRaisesCharges(checkout, everyMandate) || !CLOSED_CHECKOUT_STATUSES.includes(checkout.status)) continue
      const scheduledFor = parseTime(payment.scheduledFor)
      if (payment.checkoutId !== checkout.id || !isRaisedPending(payment) || !scheduledFor || scheduledFor.getTime() <= at.getTime()) continue
      try {
        const entry = await cancelRaisedCharge(client, checkout, payment, checkout.status === 'cancelled' ? 'auto_renew_off' : 'plan_ended')
        if (entry.marked) result.cancelled += 1
        log('billing_raised_charge_cancel_retry', { checkoutId: checkout.id, checkoutStatus: checkout.status, ...entry })
      } catch (error) {
        result.failures += 1
        log('billing_raised_charge_cancel_retry_failed', { checkoutId: checkout.id, paymentId: payment.id, message: error instanceof Error ? error.name : null })
      }
    }
    return result
  }

  /**
   * Owner (30 Nov): "Start again" on an unfinished auto-pay setup. First re-reads the mandate from Cashfree: if
   * the member approved it after all, nothing is cancelled and the plan is simply active (or waiting for the bank).
   * Otherwise the mandate is cancelled at Cashfree, then here, before the member starts a new checkout. A late
   * approval of the cancelled mandate is then ignored ('mandate_closed'), and a late charge on it is kept for a
   * refund review without starting a second plan (applyMandatePayment), so the new mandate is never taken over.
   */
  async function restartCheckout(input: { checkoutId: string; actorProfileId: string }): Promise<{
    outcome: 'cancelled' | 'active' | 'pending_approval' | 'closed'
    checkout: CheckoutRecord
  }> {
    const existing = await repository.getCheckout(input.checkoutId)
    if (!existing) throw new NothingToCancelError()
    if (CLOSED_CHECKOUT_STATUSES.includes(existing.status)) return { outcome: 'closed', checkout: existing }
    const { config, client } = await requireClient()
    if (config.environment !== existing.environment) throw new BillingNotConfiguredError()

    let subscription: CashfreeSubscription
    try {
      subscription = await client.getSubscription(existing.providerSubscriptionId)
    } catch (error) {
      log('billing_restart_check_failed', { checkoutId: existing.id, message: error instanceof Error ? error.message : null })
      throw new BillingGatewayError(error instanceof PaymentProviderError ? error.providerMessage : null)
    }
    const refreshed = await transaction((tx) => applyMandateUpdate(storeFor(tx), existing.id, statusUpdate(subscription), now(), { type: 'provider' }))
    if (refreshed) await runFollowUps(client, refreshed.followUps)
    if (refreshed?.changed) await syncContent(existing.subject)
    const checkout = refreshed?.checkout ?? existing
    if (checkout.status === 'active' || checkout.status === 'on_hold') return { outcome: 'active', checkout }
    // The bank is reviewing it: cancelling now could throw away an approval that is on its way.
    if (checkout.status === 'pending_approval') return { outcome: 'pending_approval', checkout }
    if (CLOSED_CHECKOUT_STATUSES.includes(checkout.status)) return { outcome: 'closed', checkout }

    // An expired link can no longer be approved, and a closed mandate needs no cancelling.
    const providerStatus = subscription.status.toUpperCase()
    if (!CLOSED_PROVIDER_STATUSES.has(providerStatus) && providerStatus !== 'LINK_EXPIRED') {
      try {
        await client.cancelSubscription(checkout.providerSubscriptionId)
      } catch (error) {
        log('billing_restart_cancel_failed', { checkoutId: checkout.id, message: error instanceof Error ? error.message : null })
        throw new BillingGatewayError(error instanceof PaymentProviderError ? error.providerMessage : null)
      }
    }
    const result = await transaction((tx) => applyCancellation(storeFor(tx), checkout.id, {
      now: now(),
      actor: { type: 'member', profileId: input.actorProfileId },
      reason: 'member_restarted',
    }))
    await syncContent(checkout.subject)
    return { outcome: 'cancelled', checkout: result?.checkout ?? checkout }
  }

  /**
   * Cashfree subscription webhook. Verifies the raw body (same HMAC as PG webhooks),
   * processes each delivery once, and applies it in one transaction.
   * Returns null when Cashfree is not set up (answer 503 so Cashfree retries later).
   */
  async function handleWebhook(input: { rawBody: string; headers: HeaderLookup }) {
    const config = await loadConfig()
    if (!config) return null
    const verified = verifyCashfreeSignature({
      secret: config.clientSecret,
      rawBody: input.rawBody,
      timestamp: input.headers.get('x-webhook-timestamp'),
      signature: input.headers.get('x-webhook-signature'),
    })
    if (!verified) throw new PaymentVerificationError()

    const parsed = parseSubscriptionWebhook(input.rawBody)
    if (!parsed) return { status: 'ignored' as const, type: 'unknown', reason: 'invalid_json' }
    if (!parsed.event) return { status: 'ignored' as const, type: parsed.type, reason: 'not_needed' }
    const event = parsed.event
    const checkout = await repository.getCheckoutByProviderSubscriptionId(event.subscriptionId)
    if (!checkout) return { status: 'ignored' as const, type: parsed.type, reason: 'unknown_subscription' }

    const idempotency = input.headers.get('x-idempotency-key')?.trim() || input.headers.get('x-idempotency-header')?.trim()
    const deliveryId = idempotency ? `${parsed.type}:${idempotency}` : parsed.fallbackDeliveryId
    const at = now()
    const occurredAt = parseTime(event.occurredAt) ?? at

    const outcome = await transaction(async (tx): Promise<LedgerResult | null | 'duplicate'> => {
      if (!await recordWebhookDelivery(tx, 'cashfree', deliveryId, parsed.type)) return 'duplicate'
      const store = storeFor(tx)
      if (event.kind === 'status') {
        return applyMandateUpdate(store, checkout.id, {
          providerStatus: event.status,
          occurredAt,
          nextScheduleDate: parseTime(event.nextScheduleDate),
          paymentMethod: event.paymentMethod,
          cfSubscriptionId: event.cfSubscriptionId,
          authorizationStatus: event.authorizationStatus,
          failureReason: event.failureReason,
        }, at)
      }
      return applyMandatePayment(store, checkout.id, { payment: event.payment, occurredAt }, at)
    })
    if (outcome === 'duplicate') return { status: 'duplicate' as const, type: parsed.type }
    if (outcome?.followUps.length) {
      await runFollowUps(config.environment === checkout.environment ? createClient(config) : null, outcome.followUps)
    }
    if (outcome?.changed) await syncContent(checkout.subject)
    return {
      status: 'handled' as const,
      type: parsed.type,
      changed: Boolean(outcome?.changed),
      revalidatePaths: billingPaths(checkout.subject),
    }
  }

  /**
   * Founding Member review (owner, 1 Jan 2027): after the member's lifetime plan has started, every open mandate of
   * theirs is closed (ledger closeOpenMandatesForLifetimePlan) and cancelled at Cashfree; a failed cancel is raised to the
   * team and retried by the billing job. Nothing happens unless the lifetime plan is current. Returns how many mandates
   * were closed.
   */
  async function closeMandatesForLifetimePlan(subject: BillingSubject, known?: { client: CashfreeSubscriptionsClient; environment: CashfreeConfig['environment'] }) {
    const results = await transaction((tx) => closeOpenMandatesForLifetimePlan(storeFor(tx), subject, now()))
    if (!results.length) return 0
    let cashfree = known ?? null
    if (!cashfree) {
      const config = await loadConfig()
      cashfree = config ? { client: createClient(config), environment: config.environment } : null
    }
    for (const result of results) {
      await runFollowUps(cashfree && cashfree.environment === result.checkout.environment ? cashfree.client : null, result.followUps)
    }
    await syncContent(subject)
    return results.length
  }

  /**
   * The billing job (hourly from the outbox worker, or POST /api/billing/cashfree/jobs):
   * 1. expire plans whose paid period and grace are over,
   * 2. re-read open mandates from Cashfree (missed webhooks, closed tabs) and finish
   *    cancelling mandates we replaced,
   * 2a. Founding Member (1 Jan 2027): close and cancel at Cashfree every open mandate of a member whose lifetime plan is
   *    current (closeMandatesForLifetimePlan), and finish paid Founding Member orders still waiting for access,
   * 2b. close charges never raised on a closed mandate, and cancel at Cashfree again the raised charges still pending
   *    on a closed 'merchant' mandate (cancelRaisedChargesOnClosedMandates),
   * 3. raise the charges that are due on 'merchant' mandates (Plan coupons Part B: 1–99% coupon checkouts only), and
   *    send each one's advance-notice email once; in global merchant charge mode, every mandate's renewals as before.
   *    A mandate Cashfree charges by itself ('auto', every other checkout) is never charged here in auto mode.
   * Idempotent: running it twice changes nothing more.
   */
  async function runSweep(options: { limit?: number } = {}) {
    const at = now()
    const expired = await transaction((tx) => expireAllLapsedAccess(storeFor(tx), at))
    // Every owner at once: covers plans that ended by date, admin changes and missed webhooks.
    await syncContent(null)
    // Free trials: close the records of trials that ended, remind the ones ending soon.
    const trials = await trialSweep(at).catch((error: unknown) => {
      log('billing_trial_sweep_failed', { message: error instanceof Error ? error.message : null })
      return { closed: 0, reminders: 0, failures: 1 }
    })
    const config = await loadConfig()
    // Founding Member review (1 Jan 2027): paid Founding Member orders still waiting for lifetime access, tried again
    // every hour (and listed in "Needs attention" after 2 hours).
    const founding = await finishFoundingMemberOrders().catch((error: unknown) => {
      log('billing_founding_orders_failed', { message: error instanceof Error ? error.message : null })
      return { checked: 0, started: 0, failed: true }
    })
    const summary = {
      expired, trialsClosed: trials.closed, trialReminders: trials.reminders, reconciled: 0, paymentsApplied: 0, chargesRaised: 0, chargesClosed: 0,
      chargesCancelled: 0, chargeNotices: 0, setupEmails: 0, lifetimeMandatesClosed: 0, foundingOrdersChecked: founding.checked,
      foundingOrdersStarted: founding.started, failures: trials.failures + ('failed' in founding ? 1 : 0), configured: Boolean(config),
    }
    if (!config) return summary
    const client = createClient(config)

    for (const checkout of await repository.listCheckoutsToReconcile(at, options.limit ?? 50)) {
      if (checkout.environment !== config.environment) continue
      try {
        if (checkout.status === 'replaced') {
          const closedForLifetime = await transaction((tx) => storeFor(tx).hasCheckoutAudit(checkout.id, LIFETIME_PLAN_MANDATE_CLOSED))
          await runFollowUps(client, [{
            kind: 'cancel_mandate', providerSubscriptionId: checkout.providerSubscriptionId, checkoutId: checkout.id,
            ...(closedForLifetime ? { attention: LIFETIME_PLAN_MANDATE_CANCEL_FAILED } : isSetAsideForEarlierPayment(checkout) ? { attention: 'set_aside_mandate_cancel_failed' } : {}),
          }])
        } else {
          const refreshed = await refreshCheckout(checkout.id, { force: true })
          if (refreshed && (refreshed.status === 'active' || refreshed.status === 'on_hold')) {
            summary.paymentsApplied += await syncPayments(client, refreshed).catch((error: unknown) => {
              log('billing_payments_sync_failed', { checkoutId: checkout.id, message: error instanceof Error ? error.message : null })
              return 0
            })
          }
        }
        summary.reconciled += 1
      } catch (error) {
        summary.failures += 1
        log('billing_reconcile_failed', { checkoutId: checkout.id, message: error instanceof Error ? error.message : null })
      }
    }

    // Founding Member review (1 Jan 2027): members whose lifetime plan is current with a mandate still open (the close
    // after the grant failed, or a setup was started meanwhile): closed and cancelled at Cashfree, then retried above.
    let lifetimeSubjects: BillingSubject[] = []
    try {
      lifetimeSubjects = await repository.listLifetimeMembersWithOpenMandates(at, options.limit ?? 50)
    } catch (error) {
      summary.failures += 1
      log('billing_lifetime_mandates_list_failed', { message: error instanceof Error ? error.message : null })
    }
    for (const subject of lifetimeSubjects) {
      try {
        summary.lifetimeMandatesClosed += await closeMandatesForLifetimePlan(subject, { client, environment: config.environment })
      } catch (error) {
        summary.failures += 1
        log('billing_lifetime_mandates_close_failed', { message: error instanceof Error ? error.message : null })
      }
    }

    const closed = await closeStrandedCharges(at, options.limit ?? 50)
    summary.chargesClosed = closed.closed
    summary.failures += closed.failures

    // Charges the app raised at Cashfree on a mandate that has closed since: cancelled at Cashfree again while ahead.
    const cancelled = await cancelRaisedChargesOnClosedMandates(client, at, options.limit ?? 50, config.environment)
    summary.chargesCancelled = cancelled.cancelled
    summary.failures += cancelled.failures

    // Global merchant charge mode (CASHFREE_SUBSCRIPTION_CHARGE_MODE, unchanged): every mandate's renewals. Otherwise
    // (auto, the default) only 'merchant' mandates: the query lists only them, and each row is checked again here.
    const everyMandate = chargeMode() === 'merchant'
    for (const { checkout, paidCycles } of await repository.listChargesDue(at, 48, options.limit ?? 50, { merchantOnly: !everyMandate })) {
      if (checkout.environment !== config.environment) continue
      if (!appRaisesCharges(checkout, everyMandate)) continue
      try {
        if (await raiseCharge(client, checkout, paidCycles + 1)) summary.chargesRaised += 1
      } catch (error) {
        summary.failures += 1
        log('billing_charge_raise_failed', { checkoutId: checkout.id, message: error instanceof Error ? error.message : null })
      }
    }

    const notices = await sendChargeNotices(at, options.limit ?? 50)
    summary.chargeNotices = notices.sent
    summary.failures += notices.failures

    // After the charges are raised, so a mandate the job charges itself is told the date of its first payment.
    const setupEmails = await sendSetupEmails(at, options.limit ?? 50, config.environment)
    summary.setupEmails = setupEmails.sent
    summary.failures += setupEmails.failures
    return summary
  }

  /**
   * Owner (7 Dec): the "auto-pay is set up" email, once per approved mandate (setup_email_sent_at), with the same lines
   * as "What you'll see when you set up auto-pay". To the member, or the organization's owner and administrators. A
   * failure is logged without any address or name and retried on the next run; a do-not-email address is skipped.
   */
  async function sendSetupEmails(at: Date, limit: number, environment: CheckoutRecord['environment']) {
    const result = { sent: 0, failures: 0 }
    let due: Awaited<ReturnType<SubscriptionRepository['listSetupEmailsDue']>>
    try {
      due = (await repository.listSetupEmailsDue(at, limit)).filter(({ checkout }) => checkout.environment === environment)
    } catch (error) {
      result.failures += 1
      log('billing_setup_email_list_failed', { message: error instanceof Error ? error.message : null })
      return result
    }
    if (!due.length) return result
    const mailer = await setupEmailMailer().catch(() => null)
    if (!mailer) {
      log('billing_setup_email_mailer_unavailable', { pending: due.length })
      return result
    }
    for (const { checkout, firstScheduledFor, firstPaidAt, firstChargeSent } of due) {
      try {
        const email = setupConfirmationEmail({ checkout, firstScheduledFor, firstPaidAt, firstChargeSent })
        const recipients = (await repository.listChargeNoticeRecipients(checkout.subject)).filter((recipient) => recipient.email)
        let skipped = 0
        for (const [index, recipient] of recipients.entries()) {
          const sent = await mailer({
            to: recipient.email!,
            subject: email.subject,
            text: email.text,
            html: email.html,
            idempotencyKey: `billing-setup-email/${checkout.id}/${index}`,
            category: 'billing_setup_email',
          })
          if (!sent) skipped += 1
        }
        await repository.markSetupEmailSent(checkout.id, at)
        result.sent += 1
        log('billing_setup_email_sent', { checkoutId: checkout.id, recipients: recipients.length, skipped })
      } catch (error) {
        result.failures += 1
        log('billing_setup_email_failed', { checkoutId: checkout.id, message: error instanceof Error ? error.name : null })
      }
    }
    return result
  }

  /**
   * Round 2 live test (6 Dec): a charge the app reserved but never got to Cashfree, on a mandate that has since closed
   * (auto-renew turned off, cancelled, replaced), is closed as cancelled, not charged: it is never raised again and the
   * payment history stops showing it as scheduled. Checked again inside the subject's lock.
   */
  async function closeStrandedCharges(at: Date, limit: number) {
    const result = { closed: 0, failures: 0 }
    let stranded: PaymentRecord[]
    try {
      stranded = await repository.listStrandedCharges(at, limit)
    } catch (error) {
      log('billing_stranded_charges_list_failed', { message: error instanceof Error ? error.message : null })
      return { closed: 0, failures: 1 }
    }
    for (const listed of stranded) {
      try {
        const closed = await transaction(async (tx) => {
          const store = storeFor(tx)
          await store.lockSubject(listed.subject)
          const checkout = await store.getCheckout(listed.checkoutId)
          const payment = await store.findPayment({ cfPaymentId: null, providerPaymentId: listed.providerPaymentId })
          if (!checkout || OPEN_CHECKOUT_STATUSES.includes(checkout.status)) return false
          if (!payment || payment.id !== listed.id || !isUnraised(payment)) return false
          await closeUnraisedCharge(store, payment, 'plan_ended', { checkoutStatus: checkout.status })
          return true
        })
        if (closed) {
          result.closed += 1
          log('billing_charge_closed', { checkoutId: listed.checkoutId, paymentId: listed.id, reason: 'plan_ended' })
        }
      } catch (error) {
        result.failures += 1
        log('billing_charge_close_failed', { checkoutId: listed.checkoutId, paymentId: listed.id, message: error instanceof Error ? error.message : null })
      }
    }
    return result
  }

  /** A reserved charge that Cashfree never took: still being raised, or refused. */
  function isUnraised(payment: PaymentRecord) {
    return payment.paymentType === 'CHARGE' && payment.status === 'pending' && !payment.cfPaymentId
      && (payment.rawStatus === 'RAISING' || payment.rawStatus === RAISE_ERROR)
  }

  async function closeUnraisedCharge(store: BillingStore, payment: PaymentRecord, reason: 'plan_ended' | 'grace_ended', details: Record<string, unknown> = {}) {
    const closed = await store.updatePayment(payment.id, { status: 'cancelled', rawStatus: NOT_RAISED, failureReason: reason })
    await store.audit({
      actorType: 'system', subjectType: 'subscription_payment', subjectId: payment.id, action: 'charge_closed',
      fromStatus: payment.status, toStatus: 'cancelled', amountMinor: payment.amountMinor, currency: 'INR', provider: 'cashfree',
      providerReference: payment.providerPaymentId, details: { checkoutId: payment.checkoutId, reason, rawStatus: payment.rawStatus, ...details },
    })
    return closed
  }

  /**
   * Round 2 live test (5-6 Dec): a reserved charge that never reached Cashfree is raised again on the next run, with a
   * date Cashfree accepts now. The stored date is kept while it is still at least SCHEDULED_START_MIN_MS ahead (the
   * request is then identical, idempotency key included); otherwise the charge moves to `fresh` and the row is updated,
   * so the notice email and the billing page show the real debit date.
   */
  async function reraiseAt(store: BillingStore, payment: PaymentRecord, fresh: Date) {
    const earliest = now().getTime() + SCHEDULED_START_MIN_MS
    const stored = parseTime(payment.scheduledFor)
    if (stored && stored.getTime() >= earliest) {
      return { payment: await store.updatePayment(payment.id, { rawStatus: 'RAISING' }), scheduleAt: stored }
    }
    const scheduleAt = fresh.getTime() >= earliest ? fresh : new Date(earliest)
    const moved = await store.updatePayment(payment.id, { rawStatus: 'RAISING', scheduledFor: scheduleAt.toISOString() })
    await store.audit({
      actorType: 'system', subjectType: 'subscription_payment', subjectId: payment.id, action: 'charge_rescheduled',
      fromStatus: payment.status, toStatus: payment.status, amountMinor: payment.amountMinor, currency: 'INR', provider: 'cashfree',
      providerReference: payment.providerPaymentId, details: { checkoutId: payment.checkoutId, from: payment.scheduledFor, scheduledFor: moved.scheduledFor },
    })
    return { payment: moved, scheduleAt }
  }

  /**
   * Plan coupons, Part B: the advance-notice email for each charge raised on a 'merchant' mandate, once (the payment's
   * notice_sent_at). A failure is logged without any address or name and retried on the next run; a do-not-email
   * address is skipped. Cashfree / NPCI also send their own pre-debit notice.
   */
  async function sendChargeNotices(at: Date, limit: number) {
    const result = { sent: 0, failures: 0 }
    let due: Awaited<ReturnType<SubscriptionRepository['listChargeNoticesDue']>>
    try {
      due = await repository.listChargeNoticesDue(at, limit)
    } catch (error) {
      result.failures += 1
      log('billing_charge_notice_list_failed', { message: error instanceof Error ? error.message : null })
      return result
    }
    if (!due.length) return result
    const mailer = await chargeNotices().catch(() => null)
    if (!mailer) {
      log('billing_charge_notice_mailer_unavailable', { pending: due.length })
      return result
    }
    for (const { checkout, payment } of due) {
      try {
        const attempt = chargeAttemptFromPaymentId(checkout.id, payment.providerPaymentId)
        const scheduledFor = parseTime(payment.scheduledFor)
        if (!attempt || !scheduledFor) {
          log('billing_charge_notice_skipped', { checkoutId: checkout.id, paymentId: payment.id, reason: 'not_our_charge' })
          continue
        }
        const { cycle } = attempt
        const email = chargeNoticeEmail({ checkout, cycle, scheduledFor, retry: attempt.retry })
        const recipients = (await repository.listChargeNoticeRecipients(checkout.subject)).filter((recipient) => recipient.email)
        let skipped = 0
        for (const [index, recipient] of recipients.entries()) {
          const sent = await mailer({
            to: recipient.email!,
            subject: email.subject,
            text: email.text,
            html: email.html,
            idempotencyKey: `billing-charge-notice/${payment.id}/${index}`,
          })
          if (!sent) skipped += 1
        }
        await repository.markChargeNoticeSent(payment.id, at)
        result.sent += 1
        log('billing_charge_notice_sent', { checkoutId: checkout.id, paymentId: payment.id, cycle, retry: attempt.retry, recipients: recipients.length, skipped })
      } catch (error) {
        result.failures += 1
        log('billing_charge_notice_failed', { checkoutId: checkout.id, paymentId: payment.id, message: error instanceof Error ? error.name : null })
      }
    }
    return result
  }

  /**
   * One charge per cycle, reserved in the database first. Cycle N of a 'merchant' mandate (Plan coupons Part B) is the
   * stored discounted price for payments 1..N and the plan price after; any other mandate is charged its plan price.
   */
  async function raiseCharge(client: CashfreeSubscriptionsClient, checkout: CheckoutRecord, cycle: number) {
    const firstId = chargePaymentIdFor(checkout.id, cycle)
    const amountMinor = chargeAmountForCycle(checkout, cycle)
    // Sandbox check: Cashfree / the bank do not retry a failed ON_DEMAND charge by themselves. Owner (2 Dec): on a
    // 'merchant' mandate the job retries a failed charge ONCE (retryFor below); every other mandate is charged once
    // per cycle as in today's merchant mode.
    const dueAt = parseTime(checkout.nextChargeAt) ?? now()
    const earliest = new Date(now().getTime() + SCHEDULED_START_MIN_MS)
    const firstScheduleAt = dueAt.getTime() > earliest.getTime() ? dueAt : earliest
    // Owner (2 Dec): before a retry is reserved, Cashfree must confirm that the first attempt really failed.
    if (checkout.chargeMode === 'merchant' && !await originalConfirmedFailed(client, checkout, cycle)) return false
    const reservation = await transaction(async (tx): Promise<{ payment: PaymentRecord; paymentId: string; scheduleAt: Date; retry: boolean } | null> => {
      const store = storeFor(tx)
      await store.lockSubject(checkout.subject)
      const existing = await store.findPayment({ cfPaymentId: null, providerPaymentId: firstId })
      if (existing) {
        if (existing.rawStatus === RAISE_ERROR && existing.status === 'pending') {
          const { payment, scheduleAt } = await reraiseAt(store, existing, firstScheduleAt)
          return { payment, paymentId: firstId, scheduleAt, retry: false }
        }
        // A first attempt that was not taken (failed, or cancelled at Cashfree) gets its one retry.
        if (checkout.chargeMode === 'merchant' && (existing.status === 'failed' || existing.status === 'cancelled')) return retryFor(store, checkout, cycle, existing, amountMinor)
        return null
      }
      const scheduleAt = firstScheduleAt
      const paymentId = firstId
      const payment = await store.insertPayment({
        checkoutId: checkout.id,
        subject: checkout.subject,
        providerPaymentId: paymentId,
        cfPaymentId: null,
        paymentType: 'CHARGE',
        amountMinor,
        currency: 'INR',
        status: 'pending',
        rawStatus: 'RAISING',
        failureReason: null,
        periodStart: null,
        periodEnd: null,
        scheduledFor: scheduleAt.toISOString(),
        paidAt: null,
      })
      await store.audit({
        actorType: 'system', subjectType: 'subscription_payment', subjectId: payment.id, action: 'charge_requested',
        toStatus: 'pending', amountMinor: payment.amountMinor, currency: 'INR', provider: 'cashfree', providerReference: paymentId,
        details: { checkoutId: checkout.id, cycle, scheduledFor: payment.scheduledFor },
      })
      return { payment, paymentId, scheduleAt, retry: false }
    })
    if (!reservation) return false
    const { payment: reserved, paymentId, scheduleAt, retry } = reservation
    try {
      const discounted = hasStoredDiscount(checkout) && cycle <= checkout.couponPayments
      const raised = await client.raiseCharge({
        subscriptionId: checkout.providerSubscriptionId,
        paymentId,
        amountMinor,
        scheduleAt,
        // Cashfree refused "(coupon)" on 5 Dec: the client sends this as letters and digits only ("CreatorProPayment1Coupon").
        remarks: `${discounted ? `${PLAN_LABELS[checkout.planCode]} payment ${cycle} coupon` : `${PLAN_LABELS[checkout.planCode]} renewal`}${retry ? ' retry' : ''}`,
      })
      await transaction((tx) => storeFor(tx).updatePayment(reserved.id, {
        rawStatus: raised.status.slice(0, 60),
        ...(raised.cfPaymentId ? { cfPaymentId: raised.cfPaymentId } : {}),
      }))
      return true
    } catch (error) {
      await transaction((tx) => storeFor(tx).updatePayment(reserved.id, { rawStatus: RAISE_ERROR }))
      throw error
    }
  }

  /**
   * Owner (2 Dec): the one automatic retry of a failed charge on a 'merchant' mandate, inside the subject's lock. Raised
   * about a day after the failure (never sooner than the ~1-day pre-debit floor), at the same amount for that payment
   * number, and only while the plan's grace period (the current access row's end) still covers it. Never more than one
   * retry per payment number: the retry has its own payment_id ("…r"), reserved here once.
   */
  async function retryFor(store: BillingStore, checkout: CheckoutRecord, cycle: number, failed: PaymentRecord, amountMinor: number) {
    if (cycle > 99999) return null
    const paymentId = chargeRetryPaymentIdFor(checkout.id, cycle)
    const previous = await store.findPayment({ cfPaymentId: null, providerPaymentId: paymentId })
    const access = await store.getAccessByProviderSubscriptionId(checkout.providerSubscriptionId)
    const graceEnds = parseTime(access?.periodEndsAt)
    const inGrace = (at: Date) => Boolean(access && ['active', 'past_due'].includes(access.status) && !access.cancelAtPeriodEnd && graceEnds && at.getTime() < graceEnds.getTime())
    const earliest = new Date(now().getTime() + SCHEDULED_START_MIN_MS)
    if (previous) {
      // Reserved before: only a raise that never reached Cashfree is raised again, with a date Cashfree accepts now
      // (reraiseAt), and only while the grace period still covers that date; past it, the retry is closed, not charged.
      if (previous.rawStatus !== RAISE_ERROR || previous.status !== 'pending') return null
      const stored = parseTime(previous.scheduledFor)
      const next = stored && stored.getTime() >= earliest.getTime() ? stored : earliest
      if (!inGrace(next)) {
        await closeUnraisedCharge(store, previous, 'grace_ended')
        return null
      }
      const { payment, scheduleAt } = await reraiseAt(store, previous, next)
      return { payment, paymentId, scheduleAt, retry: true }
    }
    // Owner (31 Dec): the member is setting up a different payment method for this payment (a new mandate that takes it
    // within a day or two). The retry waits; once the new mandate is approved this one is replaced and never retried,
    // and if the new setup fails or is abandoned the retry goes ahead on a later run, inside the grace period as usual.
    if (await store.hasOpenReplacement(checkout.id, new Date(now().getTime() - OPEN_REPLACEMENT_WINDOW_MS))) return null
    const failedAt = parseTime(failed.updatedAt) ?? now()
    const aDayLater = new Date(failedAt.getTime() + RETRY_AFTER_MS)
    const scheduleAt = aDayLater.getTime() > earliest.getTime() ? aDayLater : earliest
    if (!inGrace(scheduleAt)) return null
    const payment = await store.insertPayment({
      checkoutId: checkout.id,
      subject: checkout.subject,
      providerPaymentId: paymentId,
      cfPaymentId: null,
      paymentType: 'CHARGE',
      amountMinor,
      currency: 'INR',
      status: 'pending',
      rawStatus: 'RAISING',
      failureReason: null,
      periodStart: null,
      periodEnd: null,
      scheduledFor: scheduleAt.toISOString(),
      paidAt: null,
    })
    await store.audit({
      actorType: 'system', subjectType: 'subscription_payment', subjectId: payment.id, action: 'charge_retry_requested',
      toStatus: 'pending', amountMinor: payment.amountMinor, currency: 'INR', provider: 'cashfree', providerReference: paymentId,
      details: { checkoutId: checkout.id, cycle, failedPaymentId: failed.id, scheduledFor: payment.scheduledFor },
    })
    return { payment, paymentId, scheduleAt, retry: true }
  }

  /**
   * Owner (2 Dec): closes the double-charge risk of the one retry. When payment number `cycle` of a 'merchant' mandate
   * is recorded as failed and has no retry yet, its first attempt is re-read from Cashfree before a retry is reserved:
   * - FAILED / CANCELLED at Cashfree, or not in Cashfree's list at all: true (the retry may go ahead);
   * - SUCCESS or still pending at Cashfree: that answer is recorded through the ledger, and no retry (false);
   * - Cashfree unreachable, or its payments list not offered: false for this run (the job asks again next run, while
   *   the plan is still in its grace period).
   * Returns true when no confirmation is needed (nothing failed, or a retry is already reserved).
   */
  async function originalConfirmedFailed(client: CashfreeSubscriptionsClient, checkout: CheckoutRecord, cycle: number) {
    const firstId = chargePaymentIdFor(checkout.id, cycle)
    const state = await transaction(async (tx) => {
      const store = storeFor(tx)
      const first = await store.findPayment({ cfPaymentId: null, providerPaymentId: firstId })
      const retry = cycle <= 99999 ? await store.findPayment({ cfPaymentId: null, providerPaymentId: chargeRetryPaymentIdFor(checkout.id, cycle) }) : null
      return { first, retry }
    })
    if (!state.first || (state.first.status !== 'failed' && state.first.status !== 'cancelled') || state.retry) return true
    let payments: Awaited<ReturnType<CashfreeSubscriptionsClient['listSubscriptionPayments']>>
    try {
      // Sandbox check: GET /subscriptions/{id}/payments lists a merchant-raised charge with our payment_id and its
      // current payment_status (the same list the job already reads to catch up on payments).
      payments = await client.listSubscriptionPayments(checkout.providerSubscriptionId)
    } catch (error) {
      log('billing_charge_retry_unconfirmed', { checkoutId: checkout.id, cycle, reason: 'cashfree_unreachable', message: error instanceof Error ? error.name : null })
      return false
    }
    if (!payments) {
      log('billing_charge_retry_unconfirmed', { checkoutId: checkout.id, cycle, reason: 'payments_list_not_offered' })
      return false
    }
    const original = payments.find((entry) => entry.paymentId === firstId || (state.first!.cfPaymentId !== null && entry.cfPaymentId === state.first!.cfPaymentId))
    if (!original || original.status === 'FAILED' || original.status === 'CANCELLED') return true
    // Cashfree took (or is still taking) the first attempt: record its answer, and never raise the retry.
    await transaction((tx) => applyMandatePayment(storeFor(tx), checkout.id, { payment: original, occurredAt: paymentListTime(original, now()) }, now(), { type: 'provider' }))
    log('billing_charge_retry_skipped', { checkoutId: checkout.id, cycle, reason: original.status === 'SUCCESS' ? 'original_succeeded' : 'original_pending' })
    return false
  }

  async function isConfigured() {
    const config = await loadConfig()
    return config ? { configured: true as const, environment: config.environment } : { configured: false as const, environment: null }
  }

  return {
    isConfigured,
    startCheckout,
    previewCoupon,
    refreshCheckout,
    cancelAutoRenew,
    cancelCheckout,
    restartCheckout,
    handleWebhook,
    runSweep,
    closeMandatesForLifetimePlan,
  }
}

export function billingPaths(subject: BillingSubject) {
  return subject.kind === 'profile'
    ? ['/settings/billing']
    : ['/settings/billing', `/settings/billing/organizations/${subject.companyId}`]
}

export type SubscriptionService = ReturnType<typeof createSubscriptionService>

export const subscriptionService = createSubscriptionService({
  returnSiteUrl: currentSiteOrigin,
  foundingMemberOrder: (profileId, at) => foundingOrderBlockingPlanCheckout(profileId, at),
  // Loaded when the job runs: the Founding Member service itself uses this one (stopping a plan's auto-pay).
  finishFoundingMemberOrders: async () => (await import('./founding-member-runtime')).foundingMemberService.finishWaitingOrders(),
})
