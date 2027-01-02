import type { PaymentAuditEntry } from '@/features/payments/audit'
import type { CashfreeMode } from '@/features/payments/types'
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
  currency: 'INR'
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
  currency: 'INR'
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
  /**
   * Auto-pay free trials (owner 10 Dec, subscription_checkouts.trial_until, migration 0121): set on a trial checkout to
   * the free-until date fixed when the checkout started (also its first charge date at Cashfree); null (or absent) on
   * every other checkout. The plan_trials row is written when the mandate is approved.
   */
  trialUntil?: string | null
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
  currency: 'INR'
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

/**
 * How many of a member's or organization's newest payments the billing page loads (SubjectBilling.payments). A list
 * this long may leave older payments out (billing-view.ts paymentTaken).
 */
export const SUBJECT_PAYMENTS_LIMIT = 24

/**
 * Owner (16 Dec): when a subscription payment shows as paid (history, billing page, receipt). Rows stored before the
 * charged-date fix hold the request date in paid_at, a day or two before the debit, and are left as they are: a
 * successful CHARGE shows the later of paid_at and its due date (scheduled_for), so those rows show the day the money
 * moved. Any other row shows paid_at, else its due date, else when it was created.
 */
export function paymentShownAt(payment: { paymentType: string; status: string; paidAt: string | null; scheduledFor: string | null; createdAt: string | null }) {
  if (payment.paymentType === 'CHARGE' && payment.status === 'success' && payment.paidAt && payment.scheduledFor) {
    const paid = Date.parse(payment.paidAt)
    const due = Date.parse(payment.scheduledFor)
    if (Number.isFinite(paid) && Number.isFinite(due)) return due > paid ? payment.scheduledFor : payment.paidAt
  }
  return payment.paidAt ?? payment.scheduledFor ?? payment.createdAt
}

export type PaymentInsert = Omit<PaymentRecord, 'id' | 'createdAt' | 'updatedAt'>
export type PaymentPatch = Partial<Pick<PaymentRecord,
  'providerPaymentId' | 'cfPaymentId' | 'status' | 'rawStatus' | 'failureReason' | 'periodStart' | 'periodEnd' | 'paidAt' | 'amountMinor' | 'scheduledFor'>>

export type AccessInsert = Omit<AccessRecord, 'id' | 'createdAt' | 'updatedAt'>

/** billing_provider of the account_subscriptions row a free trial grants. */
export const TRIAL_BILLING_PROVIDER = 'trial'

export type TrialEndedReason = 'expired' | 'converted' | 'admin_ended'

/**
 * plan_trials.terms (migration 0121): 'no_payment' for the old trial (no payment details; every trial started before
 * the switch date), 'mandate' for the auto-pay trial started by an approved mandate (checkoutId is then set).
 */
export type TrialTerms = 'no_payment' | 'mandate'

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
  /**
   * The second reminder: 1 day before the end of a 'no_payment' trial, or (owner 13 Dec) 3 days before the first
   * payment of a 'mandate' trial. One column for both, no migration (trials.ts reminderSentAt).
   */
  reminder1dSentAt: string | null
  terms: TrialTerms
  /** The checkout whose approved mandate started a 'mandate' trial; null for a 'no_payment' trial. */
  checkoutId: string | null
  createdAt: string
  updatedAt: string
}

/** A 'mandate' trial needs its checkoutId; without terms it is a 'no_payment' trial (the column default). */
export type TrialInsert = Pick<TrialRecord, 'subject' | 'planCode' | 'startedBy' | 'startedAt' | 'endsAt'>
  & ({ terms?: 'no_payment'; checkoutId?: null } | { terms: 'mandate'; checkoutId: string })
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
  /** Auto-pay free trials: the fixed free-until date of a trial checkout (it equals startsAt without a coupon). */
  trialUntil?: Date | null
  /**
   * Owner (31 Dec): a plain purchase's first charge date, sent to Cashfree (plans.ts plainPurchaseFirstChargeAt). Saved
   * as the checkout's next_charge_at (the date shown before approval) and in its checkout_created audit row
   * (FIRST_CHARGE_SENT_DETAIL), which is how the ledger knows, with no migration, that this mandate gets the waiting
   * days once only. Absent on every other checkout and on every checkout created before the fix.
   */
  firstChargeAt?: Date | null
}

/**
 * Owner (31 Dec): the key, in a checkout's checkout_created audit row (payment_audit_events.details), of the first
 * charge date sent to Cashfree for a plain purchase. Its presence marks a mandate created after the first charge date
 * fix; mandates created before it have no such key and keep their old waiting-access rule.
 */
export const FIRST_CHARGE_SENT_DETAIL = 'firstChargeTimeSent'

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
  /**
   * Owner (31 Dec): the first charge date sent to Cashfree when this plain purchase was created (its checkout_created
   * audit row, FIRST_CHARGE_SENT_DETAIL), or null: a trial, coupon or renewal checkout, or any checkout created before
   * the fix.
   */
  firstChargeTimeSent(checkoutId: string): Promise<string | null>
  /**
   * Owner (31 Dec): is a charge of this mandate still being processed here (a payment row still pending: being raised,
   * raised, or reported pending by Cashfree)? Never charged twice: a new auto-pay is not set up meanwhile.
   */
  hasChargeInFlight(checkoutId: string): Promise<boolean>
  /**
   * Owner (31 Dec): has the member started a new auto-pay to replace this mandate (created or waiting for approval,
   * since `since`)? The billing job then holds this mandate's one retry, so the new mandate and the retry never both
   * take the overdue payment.
   */
  hasOpenReplacement(checkoutId: string, since: Date): Promise<boolean>
  /**
   * Owner (31 Dec): the latest successful charge of this mandate taken at or after `since` (when a new setup replacing
   * it was started), or null.
   */
  successfulChargeSince(checkoutId: string, since: Date): Promise<PaymentRecord | null>
  /** Owner (31 Dec): the open mandate (active, on hold or paused) that replaced this one, if any (the newest). */
  findOpenReplacement(checkoutId: string): Promise<CheckoutRecord | null>
  /** Owner (31 Dec): has this checkout an audit entry with this action (a one-time decision recorded on it)? */
  hasCheckoutAudit(checkoutId: string, action: string): Promise<boolean>
  /**
   * Founding Member review (1 Jan 2027): every open mandate of the subject (created, waiting for approval at any age,
   * active with or without access, on hold, paused), oldest first.
   */
  listOpenCheckouts(subject: BillingSubject): Promise<CheckoutRecord[]>
  /** The subject's free trial, whenever it ran (there is at most one, ever). */
  getTrial(subject: BillingSubject): Promise<TrialRecord | null>
  getTrialById(id: string): Promise<TrialRecord | null>
  insertTrial(input: TrialInsert): Promise<TrialRecord>
  updateTrial(id: string, patch: TrialPatch): Promise<TrialRecord>
}

export type LedgerActor = { type: 'provider' | 'member' | 'admin' | 'system'; profileId?: string | null }

/**
 * Follow-up work after the transaction commits, e.g. cancelling a replaced mandate at Cashfree.
 * - cancel_mandate: `attention` set when a failure must also be raised to the team (BILLING_ATTENTION_LOG).
 * - confirm_earlier_payment (owner 31 Dec): a new setup was approved after the mandate it replaces took a payment;
 *   Cashfree is asked whether that payment succeeded before the new mandate is set aside (setAsideForEarlierPayment).
 * - attention: something the team must look at (already in the audit trail); logged as BILLING_ATTENTION_LOG.
 */
export type LedgerFollowUp =
  | { kind: 'cancel_mandate'; providerSubscriptionId: string; checkoutId: string; attention?: string }
  | { kind: 'confirm_earlier_payment'; checkoutId: string; earlierCheckoutId: string; earlierProviderSubscriptionId: string; paymentId: string | null; cfPaymentId: string | null }
  | { kind: 'attention'; checkoutId: string; reason: string }

/** Owner (31 Dec): the log event the team watches for billing cases that need a person (with the audit entry). */
export const BILLING_ATTENTION_LOG = 'billing_needs_attention'

/**
 * Founding Member review (owner, 1 Jan 2027): the ledger never changes a member's current Founding Member (lifetime)
 * plan. A mandate approved, re-read or charged while that plan is current, or still open when it starts, gives no access:
 * it is closed as 'replaced' (so the billing job keeps cancelling it at Cashfree until Cashfree confirms) and this audit
 * action is written on it, with `trigger` (LifetimeMandateTrigger) in its details. Admin › Billing › "Needs attention"
 * lists it (needs-attention.ts).
 */
export const LIFETIME_PLAN_MANDATE_CLOSED = 'mandate_closed_for_lifetime_plan'
/** Cancelling such a mandate at Cashfree failed (one audit row per failure; the billing job tries again every hour). */
export const LIFETIME_PLAN_MANDATE_CANCEL_FAILED = 'lifetime_mandate_cancel_failed'
/** A successful charge on such a mandate: it gave no access and is kept on record for a refund (details: paymentId). */
export const CHARGE_WHILE_LIFETIME_PLAN = 'charge_while_lifetime_plan'
export type LifetimeMandateTrigger = 'approved' | 'reread' | 'charged' | 'lifetime_started'

/** Owner (31 Dec): the audit action that records a new setup set aside because the earlier mandate's payment went through. */
export const SET_ASIDE_FOR_EARLIER_PAYMENT = 'set_aside_earlier_payment_went_through'

/** Owner (31 Dec): the audit action that records the earlier payment was not confirmed (the new setup goes ahead as usual). */
export const EARLIER_PAYMENT_NOT_KEPT = 'earlier_payment_not_kept'

/**
 * Owner (31 Dec): a new setup that was set aside because the earlier mandate's payment went through: 'replaced' (closed,
 * its mandate cancelled at Cashfree) without ever having been activated. A mandate replaced the usual way was active.
 */
export function isSetAsideForEarlierPayment(checkout: Pick<CheckoutRecord, 'status' | 'activatedAt' | 'replacesCheckoutId'>) {
  return checkout.status === 'replaced' && !checkout.activatedAt && Boolean(checkout.replacesCheckoutId)
}

export type LedgerResult = {
  changed: boolean
  checkout: CheckoutRecord
  access: AccessRecord | null
  followUps: LedgerFollowUp[]
  /** For logs only. */
  note?: string
}
