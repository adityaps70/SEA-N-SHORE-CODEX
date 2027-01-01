import { formatMoney } from '@/features/payments/currency'
import { FIRST_CHARGE_MAX_DAYS, type BillingInterval, type BillingSubject, type PaidPlanCode } from './plans'
import type { LifetimeOrder } from './founding-member-repository'
import {
  CHARGE_WHILE_LIFETIME_PLAN,
  DUPLICATE_CYCLE_RAW_STATUS,
  LIFETIME_PLAN_MANDATE_CANCEL_FAILED,
  LIFETIME_PLAN_MANDATE_CLOSED,
  type CheckoutRecord,
  type LifetimeMandateTrigger,
  type PaymentRecord,
} from './subscription-types'

/**
 * Admin › Billing › "Needs attention" (owner, 31 Dec): billing cases a person should look at. Read-only: every item is
 * worked out from the billing tables and their audit trail (public.payment_audit_events) as they are; nothing here
 * charges, refunds, cancels or changes a billing record. The only thing written is the "Mark as checked" mark, an audit
 * row of its own (NEEDS_ATTENTION_SUBJECT_TYPE / NEEDS_ATTENTION_CHECKED_ACTION) keyed by the item's stable key.
 *
 * Pure code: the rules and their thresholds live here; needs-attention-repository.ts reads the candidates.
 */

const DAY_MS = 24 * 60 * 60 * 1000

/** The audit subject of a "Mark as checked" mark: subject_id is the item key. */
export const NEEDS_ATTENTION_SUBJECT_TYPE = 'billing_needs_attention'
/** The audit action of a "Mark as checked" mark (actor: the administrator). */
export const NEEDS_ATTENTION_CHECKED_ACTION = 'needs_attention_checked'

/**
 * The audit actions the list reads, matched as plain strings so the list works whether or not the change that writes
 * them is deployed yet.
 * - SET_ASIDE_CANCEL_FAILED: a new auto-pay was set aside (the earlier payment went through) and cancelling it at
 *   Cashfree failed.
 * - REFUND_REVIEW_ACTIONS: money taken that did not extend the plan (or was credited to a later period) and is kept on
 *   record for a refund review.
 * - FIRST_CHARGE_MOVED: Cashfree's first payment date came back more than FIRST_CHARGE_MAX_DAYS after the date we sent.
 * - AMOUNT_MISMATCH: a successful charge for less than that payment should cost; the plan was not extended for it.
 * - FIRST_CHARGE_SENT_DETAIL: the key, in a checkout's checkout_created audit details, of the first charge date we sent.
 */
export const SET_ASIDE_CANCEL_FAILED_ACTION = 'set_aside_mandate_cancel_failed'
export const REFUND_REVIEW_ACTIONS = ['charge_on_replaced_mandate', 'charge_on_replaced_mandate_credited', 'charge_on_closed_mandate', 'duplicate_cycle_charge', CHARGE_WHILE_LIFETIME_PLAN] as const
export type RefundReviewAction = typeof REFUND_REVIEW_ACTIONS[number]
export const FIRST_CHARGE_MOVED_ACTION = 'first_charge_moved_by_cashfree'
export const AMOUNT_MISMATCH_ACTION = 'charge_amount_mismatch'
export const FIRST_CHARGE_SENT_DETAIL = 'firstChargeTimeSent'
/**
 * Founding Member review (owner, 1 Jan 2027): a mandate closed because the member's lifetime plan is current (details:
 * trigger), and each failed cancel of it at Cashfree.
 */
export const LIFETIME_MANDATE_ACTIONS = [LIFETIME_PLAN_MANDATE_CLOSED, LIFETIME_PLAN_MANDATE_CANCEL_FAILED] as const
/** Founding Member review (owner, 1 Jan 2027): a paid order still without lifetime access this long after payment. */
export const FOUNDING_ORDER_WAITING_MINUTES = 120

/**
 * A payment is late once it is more than this many days past its due date with no successful payment for it. UPI
 * AutoPay and cards are taken on the due date (UPI retries for hours).
 */
export const LATE_PAYMENT_DAYS = 2
/**
 * Extra days for a bank mandate (eNACH, physical NACH): the debit is presented on the due date and takes 1-2 working
 * days to clear, and a weekend can add 2 more, so 3 extra days: a bank mandate is late after 2 + 3 = 5 days.
 */
export const BANK_MANDATE_EXTRA_DAYS = 3
const BANK_MANDATE_METHODS = ['enach', 'pnach']

/** Cashfree's first payment date this much later than the date we sent (the same threshold as the audited case). */
export const FIRST_CHARGE_MOVED_DAYS = FIRST_CHARGE_MAX_DAYS

/** Provider statuses of a mandate that can take no more money (as the billing job's reconcile list). */
const MANDATE_OVER_PROVIDER_STATUSES = ['CANCELLED', 'CUSTOMER_CANCELLED', 'COMPLETED', 'EXPIRED', 'CARD_EXPIRED']

export const NEEDS_ATTENTION_KINDS = ['mandate_not_cancelled', 'refund_review', 'payment_late', 'first_charge_moved', 'short_payment', 'lifetime_mandate', 'founding_order_waiting'] as const
export type NeedsAttentionKind = typeof NEEDS_ATTENTION_KINDS[number]

export const NEEDS_ATTENTION_KIND_LABELS: Record<NeedsAttentionKind, string> = {
  mandate_not_cancelled: 'New auto-pay not cancelled',
  refund_review: 'Review for a refund',
  payment_late: 'Payment late',
  first_charge_moved: 'First payment moved by Cashfree',
  short_payment: 'Paid less than the price',
  lifetime_mandate: 'Auto-pay while Founding Member',
  founding_order_waiting: 'Founding Member access waiting',
}

export type NeedsAttentionItem = {
  /** Stable key: the same case always has the same key (the "Mark as checked" mark is recorded against it). */
  key: string
  kind: NeedsAttentionKind
  subject: BillingSubject
  subjectName: string
  subjectHref: string
  planCode: PaidPlanCode
  /** Null for a Founding Member (lifetime) order. */
  interval: BillingInterval | null
  amountMinor: number
  /** The date that matters for this case (see each rule). */
  at: string
  reason: string
  checkoutId: string
  paymentId: string | null
  /** The Cashfree id: the mandate's subscription id, or a Founding Member order's "pln_" order id. */
  providerSubscriptionId: string
  /** Null for a Founding Member order (not recorded per order). */
  environment: CheckoutRecord['environment'] | null
  /** Set when an administrator marked it as checked. */
  checked: { at: string; byName: string } | null
}

/** Shared by every candidate row: the mandate and whose it is. */
export type CandidateBase = { checkout: CheckoutRecord; subjectName: string }

export type SetAsideCancelFailedCandidate = CandidateBase & { firstFailedAt: string; failures: number }
export type RefundReviewCandidate = CandidateBase & { eventId: string; action: string; flaggedAt: string; paymentId: string | null; payment: PaymentRecord | null }
/**
 * A successful charge on a mandate that was already closed (replaced, a never-activated new auto-pay set aside, or
 * cancelled / ended) when it was taken: found from the payment and the mandate themselves, whatever the audit trail says.
 */
export type ClosedMandateChargeCandidate = CandidateBase & {
  payment: PaymentRecord
  /** When the mandate was closed: its first mandate_replaced / mandate_cancelled / mandate_ended row, or cancelled_at. */
  closedAt: string
}
export type LatePaymentCandidate = CandidateBase & {
  /** A successful charge pays the period the due date starts (its period ends after the due date). */
  dueCovered: boolean
  /** Any successful charge on this mandate (so the late one is a renewal, not the first payment). */
  everPaid: boolean
  /** The latest charge attempt on this mandate, if any. */
  latestAttempt: { status: PaymentRecord['status']; at: string } | null
}
export type FirstChargeMovedCandidate = CandidateBase & {
  /** The first charge date we sent: the checkout_created mark, else the checkout's start date. */
  sentAt: string | null
  /** Cashfree's date: the audited one, else the stored next payment date. */
  cashfreeAt: string | null
  /** From the first_charge_moved_by_cashfree audit row (stays until checked). */
  audited: boolean
  everPaid: boolean
}
export type ShortPaymentCandidate = CandidateBase & { payment: PaymentRecord; expectedMinor: number | null; audited: boolean }
/** Founding Member review: a mandate closed because the member's lifetime plan was current, with its cancel failures. */
export type LifetimeMandateCandidate = CandidateBase & { triggers: LifetimeMandateTrigger[]; closedAt: string; cancelFailures: number }
/** Founding Member review: a paid order still waiting for lifetime access. */
export type FoundingOrderWaitingCandidate = { order: LifetimeOrder; buyerName: string }

export type NeedsAttentionCandidates = {
  setAsideCancelFailed: SetAsideCancelFailedCandidate[]
  refundReview: RefundReviewCandidate[]
  closedMandateCharges: ClosedMandateChargeCandidate[]
  latePayments: LatePaymentCandidate[]
  firstChargeMoved: FirstChargeMovedCandidate[]
  shortPayments: ShortPaymentCandidate[]
  lifetimeMandates: LifetimeMandateCandidate[]
  foundingOrdersWaiting: FoundingOrderWaitingCandidate[]
}

export type CheckedMark = { key: string; at: string; byName: string }

const KEY_PATTERN = new RegExp(`^(${NEEDS_ATTENTION_KINDS.join('|')}):[A-Za-z0-9._:-]{1,180}$`)

/** A key this list can produce (the "Mark as checked" action accepts nothing else). */
export function isNeedsAttentionKey(value: unknown): value is string {
  return typeof value === 'string' && KEY_PATTERN.test(value)
}

export function kindOfKey(key: string): NeedsAttentionKind | null {
  const kind = key.split(':')[0]
  return (NEEDS_ATTENTION_KINDS as readonly string[]).includes(kind) ? kind as NeedsAttentionKind : null
}

function ms(value: string | null | undefined) {
  if (!value) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function days(value: number) {
  return Math.floor(value / DAY_MS)
}

function shortDate(value: string | number) {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(value))
}

function base(candidate: CandidateBase): Omit<NeedsAttentionItem, 'key' | 'kind' | 'amountMinor' | 'at' | 'reason' | 'paymentId' | 'checked'> {
  const { checkout } = candidate
  return {
    subject: checkout.subject,
    subjectName: candidate.subjectName,
    subjectHref: checkout.subject.kind === 'profile' ? `/admin/users/${checkout.subject.profileId}` : '/admin/organizations',
    planCode: checkout.planCode,
    interval: checkout.interval,
    checkoutId: checkout.id,
    providerSubscriptionId: checkout.providerSubscriptionId,
    environment: checkout.environment,
  }
}

/** The mandate can still take money: not cancelled, ended or reported over by Cashfree. */
export function mandateStillOpen(checkout: Pick<CheckoutRecord, 'status' | 'providerStatus'>) {
  if (checkout.status === 'cancelled' || checkout.status === 'ended') return false
  return !MANDATE_OVER_PROVIDER_STATUSES.includes((checkout.providerStatus ?? '').toUpperCase())
}

/**
 * (a) A new auto-pay we set aside and could not cancel at Cashfree: open while the mandate can still take money (it
 * leaves the list once Cashfree reports it cancelled, or when it is marked as checked). One item per mandate, however
 * often the cancel was retried. Date: the first failed cancel.
 */
export function setAsideCancelFailedItem(candidate: SetAsideCancelFailedCandidate): NeedsAttentionItem | null {
  if (!mandateStillOpen(candidate.checkout)) return null
  const tries = candidate.failures === 1 ? 'once' : `${candidate.failures} times`
  return {
    ...base(candidate),
    key: `mandate_not_cancelled:${candidate.checkout.id}`,
    kind: 'mandate_not_cancelled',
    amountMinor: candidate.checkout.amountMinor,
    at: candidate.firstFailedAt,
    reason: `A new auto-pay was set aside because the earlier payment went through, but cancelling it at Cashfree failed (${tries}). Both auto-pays can still charge until it is cancelled at Cashfree.`,
    paymentId: null,
    checked: null,
  }
}

const REFUND_REASONS: Record<RefundReviewAction, string> = {
  charge_on_replaced_mandate: 'Charged on an auto-pay that had already been replaced. The plan was not extended for it.',
  charge_on_replaced_mandate_credited: 'The earlier auto-pay was charged after the new one was approved. The payment was credited to the next period; consider a refund.',
  charge_on_closed_mandate: 'Charged on an auto-pay that was closed before it gave access. The plan was not extended for it.',
  duplicate_cycle_charge: 'The same payment went through twice. The second one did not extend the plan.',
  charge_while_lifetime_plan: 'Charged on an auto-pay while the member has the Founding Member plan. It gave no access (Creator Pro is already theirs for life); refund it.',
}

/** (b) A payment kept on record for a refund review. One item per payment. Date: when it was paid. */
export function refundReviewItem(candidate: RefundReviewCandidate): NeedsAttentionItem | null {
  if (!(REFUND_REVIEW_ACTIONS as readonly string[]).includes(candidate.action)) return null
  const paymentId = candidate.payment?.id ?? candidate.paymentId
  return {
    ...base(candidate),
    key: `refund_review:${paymentId ?? `event-${candidate.eventId}`}`,
    kind: 'refund_review',
    amountMinor: candidate.payment?.amountMinor ?? candidate.checkout.amountMinor,
    at: candidate.payment?.paidAt ?? candidate.payment?.createdAt ?? candidate.flaggedAt,
    reason: REFUND_REASONS[candidate.action as RefundReviewAction],
    paymentId,
    checked: null,
  }
}

/** Mandate statuses that take no more money: a charge taken after one of them is for a refund review. */
const CLOSED_MANDATE_STATUSES = ['replaced', 'cancelled', 'ended']

/**
 * (b, from the data) A successful charge (never the ₹1 authorization) taken at or after its mandate was closed:
 * replaced, a new auto-pay set aside without ever being activated, cancelled or ended. Independent of the audit rows,
 * and keyed on the payment exactly like them, so the same payment is listed once whichever finds it.
 */
export function closedMandateChargeItem(candidate: ClosedMandateChargeCandidate): NeedsAttentionItem | null {
  const { checkout, payment } = candidate
  if (payment.paymentType !== 'CHARGE' || payment.status !== 'success') return null
  if (!CLOSED_MANDATE_STATUSES.includes(checkout.status)) return null
  const closed = ms(candidate.closedAt)
  const paid = ms(payment.paidAt ?? payment.createdAt)
  if (closed === null || paid === null || paid < closed) return null
  const reason = checkout.status === 'replaced'
    ? checkout.activatedAt
      ? 'Charged on an auto-pay after it had been replaced by a new one.'
      : 'Charged on a new auto-pay that was set aside (never activated).'
    : `Charged on an auto-pay after it was ${checkout.status === 'cancelled' ? 'cancelled' : 'ended'}.`
  return {
    ...base(candidate),
    key: `refund_review:${payment.id}`,
    kind: 'refund_review',
    amountMinor: payment.amountMinor,
    at: payment.paidAt ?? payment.createdAt,
    reason: `${reason} Check whether it extended the plan, and review it for a refund.`,
    paymentId: payment.id,
    checked: null,
  }
}

/**
 * The date a mandate's next payment is due: the earlier of the stored next payment date and the date the plan is paid
 * to (a renewal is due when the paid period ends, even if Cashfree moved its retry later); for a first payment with no
 * paid period yet, the next payment date. Null when neither is known.
 */
export function paymentDueAt(checkout: Pick<CheckoutRecord, 'nextChargeAt' | 'paidThroughAt'>) {
  const next = ms(checkout.nextChargeAt)
  const paid = ms(checkout.paidThroughAt)
  if (next === null) return paid
  if (paid === null) return next
  return Math.min(next, paid)
}

/** Days allowed after the due date before a payment counts as late: 2, or 2 + 3 for a bank mandate (eNACH). */
export function lateAllowanceDays(paymentMethod: string | null) {
  return LATE_PAYMENT_DAYS + (paymentMethod && BANK_MANDATE_METHODS.includes(paymentMethod.toLowerCase()) ? BANK_MANDATE_EXTRA_DAYS : 0)
}

/**
 * (c) An approved auto-pay (active, or on hold after a failed payment; charged by Cashfree or by our billing job) whose
 * first payment or renewal is MORE than the allowance past its due date, with no successful payment for it. One item
 * per mandate and due date (a later late renewal is a new item). Date: the due date.
 */
export function latePaymentItem(candidate: LatePaymentCandidate, now: Date): NeedsAttentionItem | null {
  const { checkout } = candidate
  if (checkout.status !== 'active' && checkout.status !== 'on_hold') return null
  if (candidate.dueCovered) return null
  const due = paymentDueAt(checkout)
  if (due === null) return null
  const allowance = lateAllowanceDays(checkout.paymentMethod)
  const lateBy = now.getTime() - due
  if (lateBy <= allowance * DAY_MS) return null
  const what = candidate.everPaid ? 'Renewal' : 'First payment'
  const attempt = candidate.latestAttempt
    ? candidate.latestAttempt.status === 'failed' ? ' The latest attempt failed.' : candidate.latestAttempt.status === 'pending' ? ' A payment is still pending.' : ''
    : ' No payment has been attempted.'
  const bank = allowance > LATE_PAYMENT_DAYS ? ` (bank mandate: ${allowance} days allowed)` : ''
  return {
    ...base(candidate),
    key: `payment_late:${checkout.id}:${new Date(due).toISOString().slice(0, 10)}`,
    kind: 'payment_late',
    amountMinor: checkout.amountMinor,
    at: new Date(due).toISOString(),
    reason: `${what} due ${shortDate(due)} not received: ${days(lateBy)} days late${bank}.${attempt}`,
    paymentId: null,
    checked: null,
  }
}

/**
 * (d) An approved auto-pay whose first payment date at Cashfree is MORE than FIRST_CHARGE_MOVED_DAYS after the first
 * charge date we sent. From the audit row (kept until checked), or worked out from the stored dates while the mandate is
 * approved and not charged yet. Only a mandate Cashfree charges (on one our billing job charges, Cashfree schedules
 * nothing). One item per mandate. Date: Cashfree's first payment date.
 */
export function firstChargeMovedItem(candidate: FirstChargeMovedCandidate): NeedsAttentionItem | null {
  const { checkout } = candidate
  if (checkout.chargeMode === 'merchant') return null
  if (!candidate.audited && (candidate.everPaid || (checkout.status !== 'active' && checkout.status !== 'on_hold'))) return null
  const sent = ms(candidate.sentAt)
  const cashfree = ms(candidate.cashfreeAt)
  if (sent === null || cashfree === null) return null
  if (cashfree - sent <= FIRST_CHARGE_MOVED_DAYS * DAY_MS) return null
  return {
    ...base(candidate),
    key: `first_charge_moved:${checkout.id}`,
    kind: 'first_charge_moved',
    amountMinor: checkout.amountMinor,
    at: new Date(cashfree).toISOString(),
    reason: `Cashfree's first payment date is ${shortDate(cashfree)}, ${days(cashfree - sent)} days after the date we sent (${shortDate(sent)}).`,
    paymentId: null,
    checked: null,
  }
}

/**
 * The least a successful charge on this mandate may be: the plan price, or on a mandate our billing job charges with a
 * discount coupon, the discounted price (the coupon's payments cost that much). The ₹1 authorization is not a charge.
 */
export function lowestExpectedMinor(checkout: Pick<CheckoutRecord, 'amountMinor' | 'chargeMode' | 'couponAmountMinor'>) {
  if (checkout.chargeMode === 'merchant' && typeof checkout.couponAmountMinor === 'number') return Math.min(checkout.couponAmountMinor, checkout.amountMinor)
  return checkout.amountMinor
}

/**
 * (e) A successful charge for less than its price: recorded by the ledger (charge_amount_mismatch, which knows which
 * coupon payment it was), or a successful charge below lowestExpectedMinor. Never the ₹1 authorization (not a charge), a
 * coupon payment at its discounted price, or a second payment of the same cycle. One item per payment. Date: paid.
 */
export function shortPaymentItem(candidate: ShortPaymentCandidate): NeedsAttentionItem | null {
  const { checkout, payment } = candidate
  if (payment.paymentType !== 'CHARGE' || payment.status !== 'success' || payment.rawStatus === DUPLICATE_CYCLE_RAW_STATUS) return null
  const expected = candidate.audited ? candidate.expectedMinor ?? checkout.amountMinor : lowestExpectedMinor(checkout)
  if (payment.amountMinor >= expected) return null
  return {
    ...base(candidate),
    key: `short_payment:${payment.id}`,
    kind: 'short_payment',
    amountMinor: payment.amountMinor,
    at: payment.paidAt ?? payment.createdAt,
    reason: `Paid ${formatMoney(payment.amountMinor, 'INR')}, but this payment should be ${formatMoney(expected, 'INR')}. The plan was not extended for it.`,
    paymentId: payment.id,
    checked: null,
  }
}

const LIFETIME_TRIGGER_REASONS: Record<LifetimeMandateTrigger, string> = {
  approved: 'This auto-pay was approved while the member has the Founding Member plan.',
  reread: 'This auto-pay was still running at Cashfree while the member has the Founding Member plan.',
  charged: 'This auto-pay took a payment while the member has the Founding Member plan (listed separately for a refund).',
  lifetime_started: 'This auto-pay was still open when the member’s Founding Member plan started.',
}

/**
 * (f) Founding Member review (owner, 1 Jan 2027): a mandate closed because the member's lifetime plan was current. It
 * gave no access and the lifetime plan was not changed. Approved, re-read or charged while lifetime was current: always
 * listed (until checked). Closed when the lifetime plan started: listed only while Cashfree has not confirmed the
 * cancel. One item per mandate. Date: when it was closed.
 */
export function lifetimeMandateItem(candidate: LifetimeMandateCandidate): NeedsAttentionItem | null {
  // A setup link that ran out before approval can take no money either.
  const open = mandateStillOpen(candidate.checkout) && (candidate.checkout.providerStatus ?? '').toUpperCase() !== 'LINK_EXPIRED'
  const onlyAtStart = candidate.triggers.every((trigger) => trigger === 'lifetime_started')
  if (onlyAtStart && !open) return null
  const trigger = candidate.triggers.find((entry) => entry === 'charged') ?? candidate.triggers.find((entry) => entry !== 'lifetime_started') ?? 'lifetime_started'
  const tries = candidate.cancelFailures === 1 ? ' (failed once)' : candidate.cancelFailures > 1 ? ` (failed ${candidate.cancelFailures} times)` : ''
  const cancel = open
    ? ` Cancelling it at Cashfree is not confirmed yet${tries}; the billing job tries again every hour.`
    : ' Cashfree reports it cancelled.'
  return {
    ...base(candidate),
    key: `lifetime_mandate:${candidate.checkout.id}`,
    kind: 'lifetime_mandate',
    amountMinor: candidate.checkout.amountMinor,
    at: candidate.closedAt,
    reason: `${LIFETIME_TRIGGER_REASONS[trigger]} It gave no access and was closed; the Founding Member plan was not changed.${cancel}`,
    paymentId: null,
    checked: null,
  }
}

/**
 * (g) Founding Member review (owner, 1 Jan 2027): a paid Founding Member order still without lifetime access more than
 * FOUNDING_ORDER_WAITING_MINUTES after the payment (the member's auto-pay could not be stopped yet; the billing job tries
 * again every hour). One item per order. Date: when it was paid.
 */
export function foundingOrderWaitingItem(candidate: FoundingOrderWaitingCandidate, now: Date): NeedsAttentionItem | null {
  const { order } = candidate
  const paid = ms(order.paidAt)
  if (order.status !== 'paid' || order.accessGrantedAt || order.refundDueReason || !order.profileId || paid === null) return null
  if (order.refundStatus && order.refundStatus !== 'failed') return null
  const waited = now.getTime() - paid
  if (waited <= FOUNDING_ORDER_WAITING_MINUTES * 60_000) return null
  const hours = Math.floor(waited / 3_600_000)
  return {
    subject: { kind: 'profile', profileId: order.profileId },
    subjectName: candidate.buyerName,
    subjectHref: `/admin/users/${order.profileId}`,
    planCode: 'creator_pro',
    interval: null,
    checkoutId: order.id,
    providerSubscriptionId: order.providerOrderId,
    environment: null,
    key: `founding_order_waiting:${order.id}`,
    kind: 'founding_order_waiting',
    amountMinor: order.paidAmountMinor ?? order.amountMinor,
    at: new Date(paid).toISOString(),
    reason: `Paid for the Founding Member plan ${hours === 1 ? '1 hour' : `${hours} hours`} ago, but lifetime access has not started: the member’s current auto-pay could not be stopped yet. The billing job tries again every hour; Admin › Billing › Founding Members can finish it.`,
    paymentId: null,
    checked: null,
  }
}

/** Every item the candidates make, one per key (the first wins), newest first. */
export function needsAttentionItems(candidates: NeedsAttentionCandidates, now: Date): NeedsAttentionItem[] {
  const all = [
    ...candidates.setAsideCancelFailed.map(setAsideCancelFailedItem),
    ...candidates.refundReview.map(refundReviewItem),
    ...candidates.closedMandateCharges.map(closedMandateChargeItem),
    ...candidates.latePayments.map((candidate) => latePaymentItem(candidate, now)),
    ...candidates.firstChargeMoved.map(firstChargeMovedItem),
    ...candidates.shortPayments.map(shortPaymentItem),
    ...candidates.lifetimeMandates.map(lifetimeMandateItem),
    ...candidates.foundingOrdersWaiting.map((candidate) => foundingOrderWaitingItem(candidate, now)),
  ]
  const byKey = new Map<string, NeedsAttentionItem>()
  for (const item of all) if (item && !byKey.has(item.key)) byKey.set(item.key, item)
  return [...byKey.values()].sort((a, b) => (ms(b.at) ?? 0) - (ms(a.at) ?? 0) || a.key.localeCompare(b.key))
}

/** Splits the items into open ones and those an administrator marked as checked (with who and when). */
export function splitChecked(items: NeedsAttentionItem[], marks: CheckedMark[]) {
  const byKey = new Map<string, CheckedMark>()
  for (const mark of marks) if (!byKey.has(mark.key)) byKey.set(mark.key, mark)
  const open: NeedsAttentionItem[] = []
  const checked: NeedsAttentionItem[] = []
  for (const item of items) {
    const mark = byKey.get(item.key)
    if (mark) checked.push({ ...item, checked: { at: mark.at, byName: mark.byName } })
    else open.push(item)
  }
  return { open, checked }
}
