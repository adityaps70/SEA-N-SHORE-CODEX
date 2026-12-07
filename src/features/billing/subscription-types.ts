import type { PaymentAuditEntry } from '@/features/payments/audit'
import type { CashfreeMode, PaymentCurrency } from '@/features/payments/types'
import type { BillingInterval, BillingSubject, PaidPlanCode } from './plans'

export const CHECKOUT_STATUSES = ['created', 'pending_approval', 'active', 'on_hold', 'paused', 'failed', 'cancelled', 'ended', 'replaced'] as const
/** Our state of one Cashfree subscription (mandate). */
export type CheckoutStatus = typeof CHECKOUT_STATUSES[number]

/** Mandates that can still take money or become active. */
export const OPEN_CHECKOUT_STATUSES: readonly CheckoutStatus[] = ['created', 'pending_approval', 'active', 'on_hold', 'paused']
/** Mandates that are over for good (Cashfree cancellations are final). */
export const CLOSED_CHECKOUT_STATUSES: readonly CheckoutStatus[] = ['cancelled', 'ended', 'replaced']

export type AccessStatus = 'pending' | 'trialing' | 'active' | 'past_due' | 'cancelled' | 'expired'
export const CURRENT_ACCESS_STATUSES: readonly AccessStatus[] = ['trialing', 'active', 'past_due']

export type PlanPrice = {
  id: string
  planCode: PaidPlanCode
  interval: BillingInterval
  amountMinor: number
  /** Owner (6 Dec): INR, or USD for members outside India (migration 0117). A price never changes currency. */
  currency: PaymentCurrency
  active: boolean
  providerPlanId: string | null
  providerEnvironment: CashfreeMode | null
  createdBy: string | null
  createdAt: string
  /**
   * Owner (2 Dec): an admin-only TEST price (plan_prices.admin_only, migration 0115). Offered only to signed-in Sea N
   * Shore administrators, never on public pages or caches; the only kind of price that may use the daily interval.
   */
  adminOnly?: boolean
}

export type CheckoutRecord = {
  id: string
  subject: BillingSubject
  createdBy: string | null
  planCode: PaidPlanCode
  planPriceId: string
  interval: BillingInterval
  amountMinor: number
  /** Copied from the price when the subscription is created; fixed for good (VPN or travel never changes it). */
  currency: PaymentCurrency
  environment: CashfreeMode
  providerSubscriptionId: string
  cfSubscriptionId: string | null
  sessionId: string | null
  status: CheckoutStatus
  providerStatus: string | null
  paymentMethod: string | null
  startsAt: string | null
  /** Plan coupons (owner 30 Nov): the coupon's free time ends here and the first payment is taken. */
  couponFreeUntil: string | null
  /**
   * Plan coupons, Part B (owner 1 Dec): who raises each charge. 'auto' (also when absent): Cashfree charges the PERIODIC
   * mandate itself, today's rule. 'merchant': a 1–99% coupon checkout on an ON_DEMAND mandate; the billing job raises
   * each charge (chargeAmountForCycle in plan-coupons.ts).
   */
  chargeMode?: CheckoutChargeMode
  /** Part B: the discounted price of one payment, stored once at checkout (null without a 1–99% coupon). */
  couponAmountMinor?: number | null
  /** Part B: how many payments the discounted price lasts (null without a 1–99% coupon). */
  couponPayments?: number | null
  /** Owner (2 Dec): made with an admin-only test price (the only kind of checkout that may be charged every day). */
  adminTest?: boolean
  nextChargeAt: string | null
  paidThroughAt: string | null
  replacesCheckoutId: string | null
  failureReason: string | null
  lastCheckedAt: string | null
  lastStatusEventAt: string | null
  activatedAt: string | null
  cancelledAt: string | null
  createdAt: string
  updatedAt: string
}

/** Who raises a mandate's charges (subscription_checkouts.charge_mode, migration 0115). */
export type CheckoutChargeMode = 'auto' | 'merchant'

export type CheckoutPatch = Partial<Pick<CheckoutRecord,
  | 'cfSubscriptionId'
  | 'sessionId'
  | 'status'
  | 'providerStatus'
  | 'paymentMethod'
  | 'nextChargeAt'
  | 'paidThroughAt'
  | 'failureReason'
  | 'lastCheckedAt'
  | 'lastStatusEventAt'
  | 'activatedAt'
  | 'cancelledAt'
>>

/** A row of public.account_subscriptions: what actually grants the plan. */
export type AccessRecord = {
  id: string
  subject: BillingSubject
  planCode: PaidPlanCode
  status: AccessStatus
  billingProvider: string | null
  providerSubscriptionId: string | null
  periodStartedAt: string | null
  periodEndsAt: string | null
  cancelAtPeriodEnd: boolean
  createdAt: string
  updatedAt: string
}

export type AccessPatch = Partial<Pick<AccessRecord,
  'status' | 'billingProvider' | 'providerSubscriptionId' | 'periodStartedAt' | 'periodEndsAt' | 'cancelAtPeriodEnd'>>

export type SubscriptionPaymentStatus = 'pending' | 'success' | 'failed' | 'cancelled'

export type PaymentRecord = {
  id: string
  checkoutId: string
  subject: BillingSubject
  providerPaymentId: string | null
  cfPaymentId: string | null
  paymentType: 'AUTH' | 'CHARGE'
  amountMinor: number
  currency: PaymentCurrency
  status: SubscriptionPaymentStatus
  rawStatus: string | null
  failureReason: string | null
  periodStart: string | null
  periodEnd: string | null
  scheduledFor: string | null
  paidAt: string | null
  createdAt: string
  updatedAt: string
}

/**
 * Owner (2 Dec): raw_status of a successful charge for a payment number that had already been paid (the first attempt
 * and its retry both went through). Kept on record for a refund, never counted as a paid period.
 */
export const DUPLICATE_CYCLE_RAW_STATUS = 'DUPLICATE_CYCLE'

export type PaymentInsert = Omit<PaymentRecord, 'id' | 'createdAt' | 'updatedAt'>
export type PaymentPatch = Partial<Pick<PaymentRecord,
  'providerPaymentId' | 'cfPaymentId' | 'status' | 'rawStatus' | 'failureReason' | 'periodStart' | 'periodEnd' | 'paidAt' | 'amountMinor' | 'scheduledFor'>>

export type AccessInsert = Omit<AccessRecord, 'id' | 'createdAt' | 'updatedAt'>

/** billing_provider of the account_subscriptions row a free trial grants. */
export const TRIAL_BILLING_PROVIDER = 'trial'

export type TrialEndedReason = 'expired' | 'converted' | 'admin_ended'

/** A row of public.plan_trials: the one free trial a member or organization ever gets. */
export type TrialRecord = {
  id: string
  subject: BillingSubject
  planCode: PaidPlanCode
  startedBy: string | null
  startedAt: string
  endsAt: string
  endedAt: string | null
  endedReason: TrialEndedReason | null
  extendedBy: string | null
  extendedAt: string | null
  reminder7dSentAt: string | null
  reminder1dSentAt: string | null
  createdAt: string
  updatedAt: string
}

export type TrialInsert = Pick<TrialRecord, 'subject' | 'planCode' | 'startedBy' | 'startedAt' | 'endsAt'>
export type TrialPatch = Partial<Pick<TrialRecord, 'endsAt' | 'endedAt' | 'endedReason' | 'extendedBy' | 'extendedAt' | 'reminder7dSentAt' | 'reminder1dSentAt'>>

export type CheckoutInsert = {
  id: string
  subject: BillingSubject
  createdBy: string
  price: PlanPrice
  environment: CashfreeMode
  providerSubscriptionId: string
  startsAt: Date | null
  replacesCheckoutId: string | null
  /** Set with a coupon: the first payment is taken on this date (it equals startsAt). */
  couponFreeUntil?: Date | null
  /** Part B: a 1–99% coupon checkout is 'merchant', with its discounted price and number of payments. */
  chargeMode?: CheckoutChargeMode
  couponAmountMinor?: number | null
  couponPayments?: number | null
}

/**
 * Everything the ledger needs from the database, always inside ONE transaction (the
 * SQL implementation is bound to a transaction client). Kept small so the money rules in
 * subscription-ledger.ts are tested against an in-memory implementation too.
 */
export type BillingStore = {
  /** Serializes all billing changes for one member or organization until commit. */
  lockSubject(subject: BillingSubject): Promise<void>
  /** New mandate row (status created) with its audit row. */
  insertCheckout(input: CheckoutInsert): Promise<CheckoutRecord>
  getCheckout(id: string): Promise<CheckoutRecord | null>
  getCheckoutByProviderSubscriptionId(providerSubscriptionId: string): Promise<CheckoutRecord | null>
  updateCheckout(id: string, patch: CheckoutPatch): Promise<CheckoutRecord>
  /** The subject's access row that grants the plan right now, if any. */
  getCurrentAccess(subject: BillingSubject, now: Date): Promise<AccessRecord | null>
  /** The newest access row linked to this mandate, in any status. */
  getAccessByProviderSubscriptionId(providerSubscriptionId: string): Promise<AccessRecord | null>
  insertAccess(input: AccessInsert): Promise<AccessRecord>
  updateAccess(id: string, patch: AccessPatch): Promise<AccessRecord>
  /** Marks current-status rows whose period has ended as expired (all subjects when null). */
  expireLapsedAccess(subject: BillingSubject | null, now: Date): Promise<AccessRecord[]>
  findPayment(ref: { cfPaymentId: string | null; providerPaymentId: string | null }): Promise<PaymentRecord | null>
  insertPayment(input: PaymentInsert): Promise<PaymentRecord>
  updatePayment(id: string, patch: PaymentPatch): Promise<PaymentRecord>
  hasSuccessfulChargeAfter(checkoutId: string, after: Date): Promise<boolean>
  /** Successful CHARGE payments of a mandate, leaving out `exceptPaymentId` (Part B: which payment number this is). */
  countSuccessfulCharges(checkoutId: string, exceptPaymentId: string | null): Promise<number>
  /**
   * Owner (2 Dec): true when one of these payment ids (a payment number's first attempt and its retry) already has a
   * successful charge on this mandate, leaving out `exceptPaymentId`. A second success for the same payment number is a
   * double charge (DUPLICATE_CYCLE_RAW_STATUS).
   */
  hasSuccessfulChargeWithIds(checkoutId: string, providerPaymentIds: string[], exceptPaymentId: string | null): Promise<boolean>
  audit(entry: PaymentAuditEntry): Promise<void>
  /** The subject's free trial, whenever it ran (there is at most one, ever). */
  getTrial(subject: BillingSubject): Promise<TrialRecord | null>
  getTrialById(id: string): Promise<TrialRecord | null>
  insertTrial(input: TrialInsert): Promise<TrialRecord>
  updateTrial(id: string, patch: TrialPatch): Promise<TrialRecord>
}

export type LedgerActor = { type: 'provider' | 'member' | 'admin' | 'system'; profileId?: string | null }

/** Follow-up work after the transaction commits, e.g. cancelling a replaced mandate at Cashfree. */
export type LedgerFollowUp = { kind: 'cancel_mandate'; providerSubscriptionId: string; checkoutId: string }

export type LedgerResult = {
  changed: boolean
  checkout: CheckoutRecord
  access: AccessRecord | null
  followUps: LedgerFollowUp[]
  /** For logs only. */
  note?: string
}
