import type { CashfreeSubscriptionPayment } from './cashfree-subscriptions'
import { chargeAttemptFromPaymentId, chargePaymentIdFor, chargeRetryPaymentIdFor } from './billing-config'
import { LIFETIME_BILLING_PROVIDER } from './founding-member'
import { chargeAmountForCycle } from './plan-coupons'
import { recordMandateTrial } from './trials'
import {
  addInterval,
  autoRenewAccessUntil,
  FIRST_CHARGE_MAX_DAYS,
  firstChargeAccessUntil,
  pastDueAccessUntil,
  type BillingSubject,
} from './plans'
import {
  CHARGE_WHILE_LIFETIME_PLAN,
  CLOSED_CHECKOUT_STATUSES,
  CURRENT_ACCESS_STATUSES,
  DUPLICATE_CYCLE_RAW_STATUS,
  EARLIER_PAYMENT_NOT_KEPT,
  isSetAsideForEarlierPayment,
  LIFETIME_PLAN_MANDATE_CANCEL_FAILED,
  LIFETIME_PLAN_MANDATE_CLOSED,
  SET_ASIDE_FOR_EARLIER_PAYMENT,
  type LifetimeMandateTrigger,
  type AccessRecord,
  type BillingStore,
  type CheckoutRecord,
  type CheckoutStatus,
  type LedgerActor,
  type LedgerFollowUp,
  type LedgerResult,
  type PaymentRecord,
  type SubscriptionPaymentStatus,
} from './subscription-types'

/**
 * The money rules for auto-renewing plans. Every function runs inside ONE database
 * transaction (the store is bound to it), locks the member / organization first, is
 * idempotent (webhooks retry, users double-click, the return page and webhooks race)
 * and writes a payment_audit_events row for every state change.
 *
 * Inputs are only ever verified facts: a signature-checked webhook, or Cashfree's own
 * answer to GET /subscriptions/{id}. The browser's word never reaches this module.
 *
 * Mandate (subscription_checkouts) -> access (account_subscriptions):
 *   ACTIVE                      the plan is on. A brand-new mandate gets access until its
 *                               first charge + grace; a mandate that replaces a current
 *                               plan (switch to yearly, auto-renew back on) takes over
 *                               that plan's paid-through date and the old mandate is
 *                               cancelled after commit. Never two current rows.
 *   charge SUCCESS              active; period = max(charge date, paid through) + 1 interval.
 *   charge FAILED / ON_HOLD     past_due; access continues for RENEWAL_GRACE_DAYS.
 *   PAUSED / CUSTOMER_PAUSED    auto-renew off; access until paid through.
 *   CANCELLED / COMPLETED / …   auto-renew off; access until paid through, then expired.
 *   AUTH payments               recorded, never extend access.
 *
 * A charge extends the plan only when it is at least the plan price; on a Plan coupons Part B 'merchant' mandate, at
 * least the price of that payment number (the stored discounted price for payments 1..N, chargeAmountForCycle).
 */

type Now = Date

function time(value: string | null | undefined) {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms) : null
}

function iso(date: Date) {
  return date.toISOString()
}

function later(a: Date | null, b: Date | null) {
  if (!a) return b
  if (!b) return a
  return a.getTime() >= b.getTime() ? a : b
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Owner (16 Dec): where a successful charge's period starts (before the paid-through rule: never earlier than the
 * plan is already paid to). A charge that lands on its due date, or up to a day after it, starts at the due date, so
 * a renewal continues exactly from the paid-through date (the next due date) and never drifts by the hours Cashfree
 * takes on the day. A charge with no due date, one taken early, or a late one (more than a day after its due date, e.g.
 * after a failure) starts when it was taken. Never the request date.
 */
function periodAnchor(chargedAt: Date, dueAt: Date | null) {
  if (!dueAt || chargedAt.getTime() < dueAt.getTime() || chargedAt.getTime() - dueAt.getTime() > DAY_MS) return chargedAt
  return dueAt
}

function isClosed(status: CheckoutStatus) {
  return CLOSED_CHECKOUT_STATUSES.includes(status)
}

function isCurrent(access: AccessRecord | null, now: Now): access is AccessRecord {
  if (!access || !CURRENT_ACCESS_STATUSES.includes(access.status)) return false
  const end = time(access.periodEndsAt)
  return !end || end.getTime() > now.getTime()
}

function subjectAudit(subject: BillingSubject) {
  return subject.kind === 'profile' ? { profileId: subject.profileId } : { companyId: subject.companyId }
}

function actorFields(actor: LedgerActor) {
  return { actorType: actor.type, actorProfileId: actor.profileId ?? null }
}

async function auditCheckout(store: BillingStore, actor: LedgerActor, checkout: CheckoutRecord, action: string, from: string | null, to: string | null, details: Record<string, unknown> = {}) {
  await store.audit({
    ...actorFields(actor),
    subjectType: 'subscription_checkout',
    subjectId: checkout.id,
    action,
    fromStatus: from,
    toStatus: to,
    amountMinor: checkout.amountMinor,
    currency: checkout.currency,
    provider: 'cashfree',
    providerReference: checkout.providerSubscriptionId,
    details: { ...subjectAudit(checkout.subject), plan: checkout.planCode, interval: checkout.interval, ...details },
  })
}

async function auditAccess(store: BillingStore, actor: LedgerActor, access: AccessRecord, action: string, from: string | null, details: Record<string, unknown> = {}) {
  await store.audit({
    ...actorFields(actor),
    subjectType: 'account_subscription',
    subjectId: access.id,
    action,
    fromStatus: from,
    toStatus: access.status,
    provider: access.billingProvider,
    providerReference: access.providerSubscriptionId,
    details: {
      ...subjectAudit(access.subject),
      plan: access.planCode,
      periodEndsAt: access.periodEndsAt,
      cancelAtPeriodEnd: access.cancelAtPeriodEnd,
      ...details,
    },
  })
}

async function setCheckoutStatus(store: BillingStore, actor: LedgerActor, checkout: CheckoutRecord, status: CheckoutStatus, extra: Parameters<BillingStore['updateCheckout']>[1] = {}, details: Record<string, unknown> = {}) {
  const updated = await store.updateCheckout(checkout.id, { ...extra, status })
  if (checkout.status !== status) await auditCheckout(store, actor, updated, `mandate_${status}`, checkout.status, status, details)
  return updated
}

/** Access row that belongs to this mandate and still grants the plan. */
async function currentAccessForMandate(store: BillingStore, checkout: CheckoutRecord, now: Now) {
  const linked = await store.getAccessByProviderSubscriptionId(checkout.providerSubscriptionId)
  return isCurrent(linked, now) ? linked : null
}

async function expireLapsed(store: BillingStore, subject: BillingSubject, now: Now, actor: LedgerActor) {
  const expired = await store.expireLapsedAccess(subject, now)
  for (const row of expired) await auditAccess(store, actor, row, 'access_expired', 'active', { reason: 'period_ended' })
}

/**
 * Founding Member review (owner, 1 Jan 2027): the subject's current Founding Member (lifetime) plan, or null. While it
 * is current no mandate may give access or touch that row (closeForLifetimePlan).
 */
async function currentLifetimeAccess(store: BillingStore, subject: BillingSubject, now: Now) {
  const current = await store.getCurrentAccess(subject, now)
  return current && current.billingProvider === LIFETIME_BILLING_PROVIDER ? current : null
}

/**
 * Cashfree statuses of a mandate that can take no more money (nothing left to cancel there): closed, or a setup link
 * that ran out before it was approved.
 */
export const MANDATE_OVER_AT_CASHFREE = ['CANCELLED', 'CUSTOMER_CANCELLED', 'COMPLETED', 'EXPIRED', 'CARD_EXPIRED', 'LINK_EXPIRED']

/**
 * Founding Member review (owner, 1 Jan 2027): a mandate of a member whose lifetime plan is current gives no access and
 * never changes that plan. It is closed as 'replaced' (an already closed one keeps its status), audited
 * (LIFETIME_PLAN_MANDATE_CLOSED, with the trigger) and cancelled at Cashfree after commit, with the same follow-up as a
 * replaced mandate: the billing job retries it every hour until Cashfree confirms, and each failure is raised to the
 * team (LIFETIME_PLAN_MANDATE_CANCEL_FAILED, listed in "Needs attention").
 */
async function closeForLifetimePlan(store: BillingStore, actor: LedgerActor, checkout: CheckoutRecord, now: Now, input: {
  trigger: LifetimeMandateTrigger
  lifetime: AccessRecord
  paymentId?: string
}): Promise<LedgerResult> {
  const closed = isClosed(checkout.status)
    ? checkout
    : await setCheckoutStatus(store, actor, checkout, 'replaced', { cancelledAt: checkout.cancelledAt ?? iso(now) }, { reason: LIFETIME_PLAN_MANDATE_CLOSED })
  await auditCheckout(store, actor, closed, LIFETIME_PLAN_MANDATE_CLOSED, checkout.status, closed.status, {
    trigger: input.trigger,
    lifetimeAccessId: input.lifetime.id,
    ...(input.paymentId ? { paymentId: input.paymentId } : {}),
  })
  const overAtCashfree = MANDATE_OVER_AT_CASHFREE.includes((closed.providerStatus ?? '').toUpperCase())
  return {
    changed: true, checkout: closed, access: null, note: 'lifetime_plan_current',
    followUps: overAtCashfree ? [] : [{ kind: 'cancel_mandate', providerSubscriptionId: closed.providerSubscriptionId, checkoutId: closed.id, attention: LIFETIME_PLAN_MANDATE_CANCEL_FAILED }],
  }
}

/**
 * Founding Member review (owner, 1 Jan 2027): when the member's lifetime plan has started, EVERY open mandate of theirs
 * is closed and cancelled at Cashfree (closeForLifetimePlan), not only the one behind the plan it replaced: setups still
 * waiting for approval (however old), approved mandates whose waiting access has lapsed, on hold and paused ones. Run
 * after the grant commits and again by the billing job; a member without a current lifetime plan is left alone.
 */
export async function closeOpenMandatesForLifetimePlan(store: BillingStore, subject: BillingSubject, now: Now, actor: LedgerActor = { type: 'system' }): Promise<LedgerResult[]> {
  await store.lockSubject(subject)
  const lifetime = await currentLifetimeAccess(store, subject, now)
  if (!lifetime) return []
  const results: LedgerResult[] = []
  for (const checkout of await store.listOpenCheckouts(subject)) {
    results.push(await closeForLifetimePlan(store, actor, checkout, now, { trigger: 'lifetime_started', lifetime }))
  }
  return results
}

/**
 * Points the subject's access at this mandate. Reuses the current row when there is one
 * (switch / resume / manual grant), otherwise creates a row after expiring lapsed ones,
 * so the "one current subscription per subject" unique index is never violated.
 */
async function attachAccess(store: BillingStore, checkout: CheckoutRecord, input: {
  now: Now
  periodStartedAt: Date
  accessUntil: Date
  actor: LedgerActor
  status?: 'active' | 'past_due'
}): Promise<{ access: AccessRecord; replaced: CheckoutRecord | null }> {
  const current = await store.getCurrentAccess(checkout.subject, input.now)
  // Founding Member review (1 Jan 2027): a lifetime plan is never relinked to a mandate (callers close the mandate
  // first, closeForLifetimePlan); this stops any path that did not.
  if (current?.billingProvider === LIFETIME_BILLING_PROVIDER) throw new Error('lifetime_access_not_linkable')
  if (current) {
    let replaced: CheckoutRecord | null = null
    if (current.providerSubscriptionId && current.providerSubscriptionId !== checkout.providerSubscriptionId && current.billingProvider === 'cashfree') {
      replaced = await store.getCheckoutByProviderSubscriptionId(current.providerSubscriptionId)
    }
    const end = time(current.periodEndsAt)
    const updated = await store.updateAccess(current.id, {
      status: input.status ?? (current.status === 'past_due' ? 'past_due' : 'active'),
      billingProvider: 'cashfree',
      providerSubscriptionId: checkout.providerSubscriptionId,
      cancelAtPeriodEnd: false,
      // A manual grant without an end date stays open-ended; otherwise never shorten access.
      periodEndsAt: end ? iso(later(end, input.accessUntil)!) : null,
    })
    await auditAccess(store, input.actor, updated, 'access_linked_to_mandate', current.status, {
      previousProvider: current.billingProvider,
      previousProviderReference: current.providerSubscriptionId,
    })
    return { access: updated, replaced }
  }

  await expireLapsed(store, checkout.subject, input.now, input.actor)
  const lapsed = await store.getAccessByProviderSubscriptionId(checkout.providerSubscriptionId)
  if (lapsed) {
    // This mandate's own row lapsed (e.g. a late retry succeeded): bring it back.
    const revived = await store.updateAccess(lapsed.id, {
      status: input.status ?? 'active',
      periodStartedAt: iso(input.periodStartedAt),
      periodEndsAt: iso(input.accessUntil),
      cancelAtPeriodEnd: false,
    })
    await auditAccess(store, input.actor, revived, 'access_restored', lapsed.status)
    return { access: revived, replaced: null }
  }
  const created = await store.insertAccess({
    subject: checkout.subject,
    planCode: checkout.planCode,
    status: input.status ?? 'active',
    billingProvider: 'cashfree',
    providerSubscriptionId: checkout.providerSubscriptionId,
    periodStartedAt: iso(input.periodStartedAt),
    periodEndsAt: iso(input.accessUntil),
    cancelAtPeriodEnd: false,
  })
  await auditAccess(store, input.actor, created, 'access_started', null)
  return { access: created, replaced: null }
}

async function retireReplaced(store: BillingStore, actor: LedgerActor, replaced: CheckoutRecord | null, by: CheckoutRecord): Promise<LedgerFollowUp[]> {
  if (!replaced || replaced.id === by.id || isClosed(replaced.status)) return []
  const updated = await setCheckoutStatus(store, actor, replaced, 'replaced', {}, { replacedBy: by.id })
  return [{ kind: 'cancel_mandate', providerSubscriptionId: updated.providerSubscriptionId, checkoutId: updated.id }]
}

export type MandateUpdate = {
  /** Cashfree subscription_status (INITIALIZED, ACTIVE, ON_HOLD, CANCELLED…). */
  providerStatus: string
  occurredAt: Date
  nextScheduleDate?: Date | null
  paymentMethod?: string | null
  cfSubscriptionId?: string | null
  /** From SUBSCRIPTION_AUTH_STATUS / authorization_details: ACTIVE, PENDING, FAILED. */
  authorizationStatus?: string | null
  failureReason?: string | null
  /** True for Cashfree's answer to GET (fresh), false for webhooks (may arrive out of order). */
  fromApi?: boolean
}

function unchanged(checkout: CheckoutRecord, access: AccessRecord | null, note: string): LedgerResult {
  return { changed: false, checkout, access, followUps: [], note }
}

/**
 * Owner (31 Dec): a plain purchase: Cashfree charges it (not 'merchant'), with no free trial, free-time coupon or later
 * start. Only such a checkout can carry a sent first charge date (FIRST_CHARGE_SENT_DETAIL); the store is asked only
 * for these.
 */
function isPlainPurchase(checkout: CheckoutRecord) {
  return checkout.chargeMode !== 'merchant' && !checkout.trialUntil && !checkout.couponFreeUntil && !checkout.startsAt
}

/**
 * Owner (31 Dec): Cashfree moved a plain purchase's first charge this much later than the date we sent: recorded once
 * (first approval) for the billing report. Cashfree's own method rules move it by days (eNACH T+4), never by weeks.
 */
const FIRST_CHARGE_MOVED_AUDIT_MS = FIRST_CHARGE_MAX_DAYS * DAY_MS

/**
 * Owner (31 Dec): the waiting access of an approved, not yet charged plain purchase whose first charge date was sent
 * to Cashfree, given ONCE per mandate: the same window as firstChargeAccessUntil (the first charge + grace, at least
 * FIRST_CHARGE_FALLBACK_DAYS, at most FIRST_CHARGE_MAX_DAYS) but counted from the mandate's FIRST approval
 * (activated_at, kept from the first activation), never from "now". A later re-read of the same mandate (the daily
 * reconcile, a repeated webhook) therefore works out the same window again instead of a fresh one; once it has passed
 * it gives nothing (null), and access comes back only through a successful charge (applyMandatePayment).
 *
 * The first charge it waits for: Cashfree's next_schedule_date (the date for the method actually used, e.g. eNACH
 * T+4), else the date we sent. A bank (eNACH) mandate approved late at night: sent T+2, Cashfree's date T+5 at the
 * latest, + 3 days of grace = T+8, inside the 8 days counted from approval (which is after the checkout started).
 *
 * Late approval (after the sent date had passed): whatever date Cashfree then reports, the window still ends at most
 * FIRST_CHARGE_MAX_DAYS after approval, so it can never become a free period, and nothing here raises a charge.
 */
async function waitingAccess(store: BillingStore, actor: LedgerActor, before: CheckoutRecord, current: CheckoutRecord, input: { sentFirstCharge: Date; nextScheduleDate: Date | null; now: Now }) {
  const firstApproval = time(before.activatedAt)
  const approvedAt = firstApproval ?? input.now
  const until = firstChargeAccessUntil(approvedAt, input.nextScheduleDate ?? input.sentFirstCharge)
  if (!firstApproval && input.nextScheduleDate && input.nextScheduleDate.getTime() - input.sentFirstCharge.getTime() > FIRST_CHARGE_MOVED_AUDIT_MS) {
    await auditCheckout(store, actor, current, 'first_charge_moved_by_cashfree', current.status, current.status, {
      firstChargeTimeSent: iso(input.sentFirstCharge),
      nextScheduleDate: iso(input.nextScheduleDate),
    })
  }
  return until.getTime() > input.now.getTime() ? until : null
}

/** The earlier mandate can still renew the plan by itself (not cancelled, ended, replaced, paused or failed). */
function earlierStillRenews(earlier: CheckoutRecord) {
  return earlier.status === 'active' || earlier.status === 'on_hold'
}

/** A coupon checkout (free time, or discounted payments raised by Sea N Shore): left as it was (owner 31 Dec). */
function isCouponCheckout(checkout: CheckoutRecord) {
  return checkout.chargeMode === 'merchant' || Boolean(checkout.couponFreeUntil)
}

/**
 * Owner (31 Dec, after review): a new setup that replaces the member's current auto-renewing mandate (any plan change
 * or "Use a different payment method": a first charge date sent, a start on the paid-to date, monthly to yearly), approved
 * for the first time after the mandate it replaces took a payment (its renewal, or Cashfree's own retry of an overdue
 * one). The owner's rule: keep the earlier mandate (it has just paid) and set the new one aside, so the member is not
 * charged again; only once Cashfree confirms that payment succeeded (the service asks, confirm_earlier_payment). Null
 * (the usual approval) when:
 * - the setup was approved before, replaces nothing, or is a coupon checkout (left as it was);
 * - the earlier mandate is closed (cancelled, ended, replaced) or paused: the new one is kept as usual, nothing moves;
 * - no successful payment of the earlier mandate since the new setup started (a pending one is not enough);
 * - it was already decided that the payment is not kept (EARLIER_PAYMENT_NOT_KEPT).
 */
async function earlierPaymentToKeep(store: BillingStore, checkout: CheckoutRecord) {
  if (checkout.activatedAt || !checkout.replacesCheckoutId || isCouponCheckout(checkout)) return null
  const earlier = await store.getCheckout(checkout.replacesCheckoutId)
  if (!earlier || !earlierStillRenews(earlier)) return null
  const payment = await store.successfulChargeSince(earlier.id, new Date(Date.parse(checkout.createdAt)))
  if (!payment) return null
  if (await store.hasCheckoutAudit(checkout.id, EARLIER_PAYMENT_NOT_KEPT)) return null
  return { earlier, payment }
}

async function activate(store: BillingStore, checkout: CheckoutRecord, update: MandateUpdate, now: Now, actor: LedgerActor): Promise<LedgerResult> {
  // Founding Member review (1 Jan 2027): approved (or re-read as active, e.g. by the daily job) while the member's
  // lifetime plan is current: no access, closed and cancelled at Cashfree; the lifetime row is not touched.
  const lifetime = await currentLifetimeAccess(store, checkout.subject, now)
  if (lifetime) return closeForLifetimePlan(store, actor, checkout, now, { trigger: checkout.activatedAt ? 'reread' : 'approved', lifetime })
  // Owner (31 Dec): the earlier mandate paid while this setup waited for approval: nothing is approved here yet (no
  // access, the earlier mandate is not replaced); Cashfree is asked first. Every approval report (webhook, poll, the
  // daily job) asks again until it is decided, so a failed check is retried.
  const keep = await earlierPaymentToKeep(store, checkout)
  if (keep) {
    return {
      changed: false, checkout, access: null, note: 'earlier_payment_to_confirm',
      followUps: [{
        kind: 'confirm_earlier_payment', checkoutId: checkout.id, earlierCheckoutId: keep.earlier.id,
        earlierProviderSubscriptionId: keep.earlier.providerSubscriptionId, paymentId: keep.payment.providerPaymentId, cfPaymentId: keep.payment.cfPaymentId,
      }],
    }
  }
  const wasStatus = checkout.status
  // Plan coupons, Part B: on a 'merchant' (ON_DEMAND) mandate Cashfree schedules nothing; the billing job raises each
  // charge from nextChargeAt, so Cashfree's next_schedule_date is not used for it.
  // Sandbox check: an approved ON_DEMAND mandate reports subscription_status ACTIVE (after the ₹1 authorization), by
  // webhook and by GET /subscriptions/{id}, exactly like a PERIODIC one.
  const merchant = checkout.chargeMode === 'merchant'
  let current = await setCheckoutStatus(store, actor, checkout, 'active', {
    activatedAt: checkout.activatedAt ?? iso(now),
    failureReason: null,
    ...(update.nextScheduleDate && !merchant ? { nextChargeAt: iso(update.nextScheduleDate) } : {}),
  })

  const own = await currentAccessForMandate(store, current, now)
  if (own) {
    // Resumed after a pause: auto-renew is on again.
    if (own.cancelAtPeriodEnd) {
      const paidThrough = time(current.paidThroughAt)
      const resumed = await store.updateAccess(own.id, {
        cancelAtPeriodEnd: false,
        ...(paidThrough ? { periodEndsAt: iso(later(time(own.periodEndsAt), autoRenewAccessUntil(paidThrough))!) } : {}),
      })
      await auditAccess(store, actor, resumed, 'auto_renew_resumed', own.status)
      return { changed: true, checkout: current, access: resumed, followUps: [] }
    }
    return { changed: wasStatus !== 'active', checkout: current, access: own, followUps: [] }
  }

  const existing = await store.getCurrentAccess(current.subject, now)
  let paidThrough = time(current.paidThroughAt)
  if (existing && !paidThrough) {
    // Taking over a current plan: carry its paid-through date so nobody pays twice for it.
    const previous = existing.providerSubscriptionId && existing.billingProvider === 'cashfree'
      ? await store.getCheckoutByProviderSubscriptionId(existing.providerSubscriptionId)
      : null
    paidThrough = time(previous?.paidThroughAt) ?? time(existing.periodEndsAt)
    if (paidThrough && paidThrough.getTime() > now.getTime()) {
      current = await store.updateCheckout(current.id, {
        paidThroughAt: iso(paidThrough),
        nextChargeAt: current.nextChargeAt ?? iso(paidThrough),
      })
    } else {
      paidThrough = null
    }
  }

  // Owner (31 Dec): a new auto-pay over a current plan sent with a first charge date (a plan change over a plan paid to
  // less than ~26 hours ahead, or "Use a different payment method") whose plan was paid further meanwhile by the old
  // mandate, when that payment was not kept (Cashfree did not confirm it, or the old mandate had closed; a confirmed one
  // sets this setup aside instead, earlierPaymentToKeep): its first payment then pays the period after that one (never
  // the same period twice, see applyMandatePayment), and it is audited once for the team to review.
  if (!checkout.activatedAt && current.replacesCheckoutId && paidThrough && !merchant) {
    const sent = time(await store.firstChargeTimeSent(current.id))
    if (sent && paidThrough.getTime() > sent.getTime() + DAY_MS) {
      await auditCheckout(store, actor, current, 'first_charge_before_paid_through', current.status, current.status, {
        firstChargeTimeSent: iso(sent), paidThroughAt: iso(paidThrough),
      })
    }
  }

  // Auto-pay free trials (owner 10 Dec): approving a trial checkout's mandate starts the subject's one trial (the
  // plan_trials row, terms 'mandate'), ending at the free-until date fixed when the checkout started.
  const trialUntil = time(current.trialUntil)
  if (trialUntil) await recordMandateTrial(store, current, { trialUntil, now, actor })

  // Plan coupons (owner 30 Nov): the coupon's free time is covered like a paid period, so access runs until the first
  // payment, also after a free trial (whose end would otherwise be the last day of access). An auto-pay trial's free
  // month is covered the same way, and a free-time coupon on a trial checkout starts where the trial ends (its free
  // time ends later), so the later of the two is the first payment. Turning auto-renew off during the free time keeps
  // the plan exactly until then (endMandate: access until paid through).
  const couponUntil = later(trialUntil, time(current.couponFreeUntil))
  if (couponUntil && couponUntil.getTime() > now.getTime() && (!paidThrough || couponUntil.getTime() > paidThrough.getTime())) {
    paidThrough = couponUntil
    current = await store.updateCheckout(current.id, {
      paidThroughAt: iso(couponUntil),
      nextChargeAt: iso(later(time(current.nextChargeAt), couponUntil)!),
    })
  }

  // Part B: the first charge of a 'merchant' mandate is due when an equivalent checkout's would be: the end of the free
  // trial or current plan (paid-through above), its scheduled start, or straight after approval. The job raises it.
  if (merchant && !current.nextChargeAt) {
    current = await store.updateCheckout(current.id, { nextChargeAt: iso(time(current.startsAt) ?? now) })
  }

  const firstCharge = merchant ? time(current.startsAt) : update.nextScheduleDate ?? time(current.startsAt)
  let accessUntil: Date
  if (paidThrough && paidThrough.getTime() > now.getTime()) {
    accessUntil = autoRenewAccessUntil(paidThrough)
  } else {
    // Owner (31 Dec): a plain purchase created after the first charge date fix gets its waiting days ONCE (see
    // waitingAccess). Trials, coupons, renewals and every mandate created before the fix keep today's rule below.
    const sentFirstCharge = isPlainPurchase(current) ? time(await store.firstChargeTimeSent(current.id)) : null
    if (sentFirstCharge) {
      const waiting = await waitingAccess(store, actor, checkout, current, { sentFirstCharge, nextScheduleDate: update.nextScheduleDate ?? null, now })
      if (!waiting) {
        if (!existing) return { changed: wasStatus !== 'active', checkout: current, access: null, followUps: [], note: 'waiting_access_already_given' }
        // A current plan from elsewhere (e.g. a team grant) is linked as before; attachAccess never shortens it.
        accessUntil = now
      } else {
        accessUntil = waiting
      }
    } else {
      accessUntil = firstChargeAccessUntil(now, firstCharge)
    }
  }
  const { access, replaced } = await attachAccess(store, current, { now, periodStartedAt: now, accessUntil, actor })
  const followUps = await retireReplaced(store, actor, replaced, current)
  return { changed: true, checkout: current, access, followUps }
}

/**
 * Owner (31 Dec): Cashfree confirmed that the earlier mandate's payment succeeded. The new setup is set aside: closed as
 * 'replaced' (never activated, no access), and its mandate cancelled at Cashfree (follow-up, retried by the billing job
 * with the other replaced mandates, and raised to the team if it fails). The earlier mandate keeps the period it paid
 * for and its auto-renew; it is never cancelled here. When the earlier mandate has closed meanwhile, or the new setup
 * was approved the usual way meanwhile, nothing is set aside (null).
 */
export async function setAsideForEarlierPayment(store: BillingStore, checkoutId: string, now: Now, actor: LedgerActor = { type: 'system' }): Promise<LedgerResult | null> {
  const loaded = await store.getCheckout(checkoutId)
  if (!loaded) return null
  await store.lockSubject(loaded.subject)
  const checkout = (await store.getCheckout(checkoutId))!
  if (isClosed(checkout.status) || checkout.activatedAt || !checkout.replacesCheckoutId) return null
  const earlier = await store.getCheckout(checkout.replacesCheckoutId)
  if (!earlier || !earlierStillRenews(earlier)) return null
  const updated = await setCheckoutStatus(store, actor, checkout, 'replaced', { cancelledAt: iso(now) }, { reason: SET_ASIDE_FOR_EARLIER_PAYMENT, keptCheckoutId: earlier.id })
  await auditCheckout(store, actor, updated, SET_ASIDE_FOR_EARLIER_PAYMENT, 'replaced', 'replaced', { keptCheckoutId: earlier.id, keptPaidThroughAt: earlier.paidThroughAt })
  return {
    changed: true, checkout: updated, access: null, note: SET_ASIDE_FOR_EARLIER_PAYMENT,
    followUps: [{ kind: 'cancel_mandate', providerSubscriptionId: updated.providerSubscriptionId, checkoutId: updated.id, attention: 'set_aside_mandate_cancel_failed' }],
  }
}

/** Owner (31 Dec): the earlier payment is not kept (not confirmed by Cashfree, or its mandate closed): approve as usual. */
export async function recordEarlierPaymentNotKept(store: BillingStore, checkoutId: string, reason: string, actor: LedgerActor = { type: 'system' }) {
  const checkout = await store.getCheckout(checkoutId)
  if (!checkout || await store.hasCheckoutAudit(checkoutId, EARLIER_PAYMENT_NOT_KEPT)) return
  await auditCheckout(store, actor, checkout, EARLIER_PAYMENT_NOT_KEPT, checkout.status, checkout.status, { reason })
}

async function markPastDue(store: BillingStore, checkout: CheckoutRecord, failedAt: Date, now: Now, actor: LedgerActor, reason: string | null) {
  const access = await store.getAccessByProviderSubscriptionId(checkout.providerSubscriptionId)
  if (!access || access.cancelAtPeriodEnd || !['active', 'trialing', 'past_due', 'expired'].includes(access.status)) return access
  if (await store.hasSuccessfulChargeAfter(checkout.id, failedAt)) return access
  const until = pastDueAccessUntil(time(checkout.paidThroughAt), failedAt)
  const end = time(access.periodEndsAt)
  if (access.status === 'expired') {
    // Only a lapse inside the grace window comes back as past due.
    if (until.getTime() <= now.getTime()) return access
    const current = await store.getCurrentAccess(checkout.subject, now)
    if (current) return access
    // Free the "one current row" slot held by any lapsed row before reviving this one.
    await expireLapsed(store, checkout.subject, now, actor)
  }
  const nextEnd = end ? later(end, until)! : until
  if (access.status === 'past_due' && end && end.getTime() >= nextEnd.getTime()) return access
  const updated = await store.updateAccess(access.id, { status: 'past_due', periodEndsAt: iso(nextEnd) })
  await auditAccess(store, actor, updated, 'renewal_failed', access.status, { failedAt: iso(failedAt), reason })
  return updated
}

async function endMandate(store: BillingStore, checkout: CheckoutRecord, target: 'paused' | 'cancelled' | 'ended', update: MandateUpdate, now: Now, actor: LedgerActor): Promise<LedgerResult> {
  const nextStatus: CheckoutStatus = checkout.status === 'replaced' ? 'replaced' : target
  const updated = await setCheckoutStatus(store, actor, checkout, nextStatus, {
    ...(target === 'paused' ? {} : { cancelledAt: checkout.cancelledAt ?? iso(now) }),
  }, { providerStatus: update.providerStatus })

  const access = await currentAccessForMandate(store, updated, now)
  if (!access) return { changed: checkout.status !== nextStatus, checkout: updated, access: null, followUps: [] }

  const paidThrough = time(updated.paidThroughAt)
  if (!paidThrough || paidThrough.getTime() <= now.getTime()) {
    // Nothing paid beyond today (never charged, or the grace after a failed renewal): stop now.
    const stopped = await store.updateAccess(access.id, {
      status: paidThrough ? 'expired' : 'cancelled',
      cancelAtPeriodEnd: true,
      periodEndsAt: iso(now),
    })
    await auditAccess(store, actor, stopped, 'access_ended', access.status, { reason: update.providerStatus })
    return { changed: true, checkout: updated, access: stopped, followUps: [] }
  }
  if (access.cancelAtPeriodEnd && access.periodEndsAt === iso(paidThrough)) {
    return { changed: checkout.status !== nextStatus, checkout: updated, access, followUps: [] }
  }
  const scheduled = await store.updateAccess(access.id, { cancelAtPeriodEnd: true, periodEndsAt: iso(paidThrough) })
  await auditAccess(store, actor, scheduled, target === 'paused' ? 'auto_renew_paused' : 'auto_renew_cancelled', access.status, { reason: update.providerStatus })
  return { changed: true, checkout: updated, access: scheduled, followUps: [] }
}

/**
 * Applies a verified subscription status (webhook or GET /subscriptions/{id}).
 * Returns what changed plus follow-ups to run after commit.
 */
export async function applyMandateUpdate(store: BillingStore, checkoutId: string, update: MandateUpdate, now: Now, actor: LedgerActor = { type: 'provider' }): Promise<LedgerResult | null> {
  const loaded = await store.getCheckout(checkoutId)
  if (!loaded) return null
  await store.lockSubject(loaded.subject)
  let checkout = (await store.getCheckout(checkoutId))!

  const lastEvent = time(checkout.lastStatusEventAt)
  if (!update.fromApi && lastEvent && update.occurredAt.getTime() < lastEvent.getTime()) {
    return unchanged(checkout, null, 'stale_event')
  }
  checkout = await store.updateCheckout(checkout.id, {
    providerStatus: update.providerStatus.slice(0, 60),
    // Only webhooks advance the event clock (they can arrive out of order); a GET answer
    // is always current. Each transition below also refuses to move backwards.
    ...(update.fromApi ? { lastCheckedAt: iso(now) } : { lastStatusEventAt: iso(later(lastEvent, update.occurredAt)!) }),
    ...(update.cfSubscriptionId && !checkout.cfSubscriptionId ? { cfSubscriptionId: update.cfSubscriptionId } : {}),
    ...(update.paymentMethod ? { paymentMethod: update.paymentMethod } : {}),
  })

  const status = update.providerStatus.toUpperCase()
  const authFailed = update.authorizationStatus?.toUpperCase() === 'FAILED'

  if (status === 'CANCELLED' || status === 'CUSTOMER_CANCELLED') return endMandate(store, checkout, 'cancelled', update, now, actor)
  if (status === 'COMPLETED' || status === 'EXPIRED' || status === 'CARD_EXPIRED') return endMandate(store, checkout, 'ended', update, now, actor)
  if (isClosed(checkout.status)) return unchanged(checkout, null, 'mandate_closed')
  if (status === 'PAUSED' || status === 'CUSTOMER_PAUSED') return endMandate(store, checkout, 'paused', update, now, actor)

  if (status === 'ACTIVE' && !authFailed) return activate(store, checkout, update, now, actor)

  if (status === 'ON_HOLD') {
    const updated = await setCheckoutStatus(store, actor, checkout, 'on_hold')
    const access = await markPastDue(store, updated, update.occurredAt, now, actor, update.failureReason ?? 'on_hold')
    return { changed: true, checkout: updated, access, followUps: [] }
  }

  if (status === 'BANK_APPROVAL_PENDING' || (status === 'INITIALIZED' && update.authorizationStatus?.toUpperCase() === 'PENDING')) {
    if (checkout.status !== 'created' && checkout.status !== 'failed') return unchanged(checkout, null, 'already_past_approval')
    const updated = await setCheckoutStatus(store, actor, checkout, 'pending_approval', { failureReason: null })
    return { changed: true, checkout: updated, access: null, followUps: [] }
  }

  if (authFailed || status === 'LINK_EXPIRED') {
    if (checkout.status !== 'created' && checkout.status !== 'pending_approval') return unchanged(checkout, null, 'not_awaiting_approval')
    const updated = await setCheckoutStatus(store, actor, checkout, 'failed', {
      failureReason: (update.failureReason ?? (status === 'LINK_EXPIRED' ? 'link_expired' : 'authorization_failed')).slice(0, 500),
    })
    return { changed: true, checkout: updated, access: null, followUps: [] }
  }

  return unchanged(checkout, null, 'status_recorded')
}

function paymentStatus(raw: string): SubscriptionPaymentStatus {
  const status = raw.toUpperCase()
  if (status === 'SUCCESS') return 'success'
  if (status === 'FAILED') return 'failed'
  if (status === 'CANCELLED' || status === 'VOID') return 'cancelled'
  return 'pending'
}

export type PaymentUpdate = {
  payment: CashfreeSubscriptionPayment
  /** When Cashfree reported the payment (webhook event_time); see paymentListTime for a payments-list catch-up. */
  occurredAt: Date
}

/**
 * occurredAt for a payment read from Cashfree's payments list, which has no event time: its completion time, else its
 * due date, else (last resort) the request date, else `fallback`.
 */
export function paymentListTime(payment: CashfreeSubscriptionPayment, fallback: Date) {
  return time(payment.completedAt) ?? time(payment.scheduledFor) ?? time(payment.initiatedAt) ?? fallback
}

/**
 * Records one mandate payment (idempotent on Cashfree's payment ids) and applies it:
 * a successful CHARGE extends the plan by one interval, a failed CHARGE starts the grace
 * period. A payment that was already recorded as successful never changes again.
 */
export async function applyMandatePayment(store: BillingStore, checkoutId: string, input: PaymentUpdate, now: Now, actor: LedgerActor = { type: 'provider' }): Promise<(LedgerResult & { payment: PaymentRecord }) | null> {
  const loaded = await store.getCheckout(checkoutId)
  if (!loaded) return null
  await store.lockSubject(loaded.subject)
  let checkout = (await store.getCheckout(checkoutId))!
  const { payment } = input
  const status = paymentStatus(payment.status)
  // Plan coupons, Part B: a 'merchant' checkout's charges are the ones the app raised; their amount (discounted for
  // payments 1..N) is on the reserved row. Every 'auto' checkout keeps today's rule exactly.
  const merchant = checkout.chargeMode === 'merchant'

  const existing = await store.findPayment({ cfPaymentId: payment.cfPaymentId, providerPaymentId: payment.paymentId })
  const amountMinor = payment.amountMinor ?? (payment.paymentType === 'AUTH' ? 0 : merchant ? existing?.amountMinor ?? checkout.amountMinor : checkout.amountMinor)
  if (existing && (existing.status === 'success' || existing.status === status)) {
    return { changed: false, checkout, access: null, followUps: [], payment: existing, note: 'payment_already_recorded' }
  }

  // A failure keeps its old timing (grace and "failed after a success" checks are unchanged).
  const failedAt = time(payment.initiatedAt) ?? time(payment.scheduledFor) ?? input.occurredAt
  // Owner (16 Dec): a success is dated when the money moved, never when the request was created (initiatedAt is when
  // the request and its pre-debit notice went out: about a day ahead for merchant charges, two for auto). Cashfree's
  // completion time when it sends one, else when the news happened (input.occurredAt: the webhook's event_time; a
  // payments-list catch-up passes the due date, then the request date, as it has no event time). Never before the
  // request itself was created.
  const chargedAt = later(time(payment.completedAt) ?? input.occurredAt, time(payment.initiatedAt))!
  let record: PaymentRecord
  if (existing) {
    record = await store.updatePayment(existing.id, {
      status,
      rawStatus: payment.status.slice(0, 60),
      failureReason: status === 'failed' ? (payment.failureReason ?? 'payment_failed').slice(0, 500) : null,
      ...(payment.cfPaymentId && !existing.cfPaymentId ? { cfPaymentId: payment.cfPaymentId } : {}),
      ...(payment.paymentId && !existing.providerPaymentId ? { providerPaymentId: payment.paymentId } : {}),
      // Part B: receipts and history show the amount actually charged, as Cashfree reports it.
      ...(merchant && payment.amountMinor !== null && payment.amountMinor !== existing.amountMinor ? { amountMinor: payment.amountMinor } : {}),
    })
  } else {
    record = await store.insertPayment({
      checkoutId: checkout.id,
      subject: checkout.subject,
      providerPaymentId: payment.paymentId,
      cfPaymentId: payment.cfPaymentId,
      paymentType: payment.paymentType,
      amountMinor,
      currency: 'INR',
      status,
      rawStatus: payment.status.slice(0, 60),
      failureReason: status === 'failed' ? (payment.failureReason ?? 'payment_failed').slice(0, 500) : null,
      periodStart: null,
      periodEnd: null,
      scheduledFor: payment.scheduledFor ? time(payment.scheduledFor)?.toISOString() ?? null : null,
      paidAt: null,
    })
  }
  await store.audit({
    ...actorFields(actor),
    subjectType: 'subscription_payment',
    subjectId: record.id,
    action: `payment_${status}`,
    fromStatus: existing?.status ?? null,
    toStatus: status,
    amountMinor: record.amountMinor,
    currency: 'INR',
    provider: 'cashfree',
    providerReference: payment.cfPaymentId ?? payment.paymentId,
    details: { ...subjectAudit(checkout.subject), checkoutId: checkout.id, paymentType: payment.paymentType, reason: record.failureReason },
  })

  if (payment.paymentType === 'AUTH') {
    return { changed: true, checkout, access: null, followUps: [], payment: record, note: 'auth_payment_recorded' }
  }

  if (status === 'failed') {
    checkout = await store.updateCheckout(checkout.id, { failureReason: record.failureReason })
    const access = await markPastDue(store, checkout, failedAt, now, actor, record.failureReason)
    return { changed: true, checkout, access, followUps: [], payment: record }
  }
  if (status !== 'success') return { changed: true, checkout, access: null, followUps: [], payment: record }

  // Founding Member review (1 Jan 2027): money taken on a mandate while the member's lifetime plan is current extends
  // nothing and never touches that plan: kept on record for a refund (CHARGE_WHILE_LIFETIME_PLAN, "Needs attention"),
  // and the mandate is closed and cancelled at Cashfree.
  const lifetime = await currentLifetimeAccess(store, checkout.subject, now)
  if (lifetime) {
    record = await store.updatePayment(record.id, { paidAt: iso(chargedAt) })
    await auditCheckout(store, actor, checkout, CHARGE_WHILE_LIFETIME_PLAN, checkout.status, checkout.status, { paymentId: record.id, amountMinor })
    const closed = await closeForLifetimePlan(store, actor, checkout, now, { trigger: 'charged', lifetime, paymentId: record.id })
    return {
      ...closed, payment: record, note: CHARGE_WHILE_LIFETIME_PLAN,
      followUps: [...closed.followUps, { kind: 'attention', checkoutId: checkout.id, reason: CHARGE_WHILE_LIFETIME_PLAN }],
    }
  }

  if (merchant) {
    // Part B: payment number `cycle` must be at least what that payment costs: the stored discounted price for payments
    // 1..N, the plan price after. Anything less never extends the plan; the team reviews it from the audit trail.
    // Owner (2 Dec): the payment number comes from our own payment id when it is ours (first attempt "sc…<n>" or its
    // retry "sc…<n>r"), otherwise from the successes before it.
    const attempt = chargeAttemptFromPaymentId(checkout.id, record.providerPaymentId) ?? chargeAttemptFromPaymentId(checkout.id, payment.paymentId)
    if (attempt) {
      const ids = [chargePaymentIdFor(checkout.id, attempt.cycle), ...(attempt.cycle <= 99999 ? [chargeRetryPaymentIdFor(checkout.id, attempt.cycle)] : [])]
      if (await store.hasSuccessfulChargeWithIds(checkout.id, ids, record.id)) {
        // Both attempts at this payment number went through: kept on record for a refund, never a second period.
        record = await store.updatePayment(record.id, { rawStatus: DUPLICATE_CYCLE_RAW_STATUS })
        await auditCheckout(store, actor, checkout, 'duplicate_cycle_charge', checkout.status, checkout.status, { paymentId: record.id, amountMinor, cycle: attempt.cycle })
        return { changed: true, checkout, access: null, followUps: [], payment: record, note: 'duplicate_cycle_charge' }
      }
    }
    const cycle = attempt?.cycle ?? await store.countSuccessfulCharges(checkout.id, record.id) + 1
    const expectedMinor = chargeAmountForCycle(checkout, cycle)
    if (amountMinor < expectedMinor) {
      await auditCheckout(store, actor, checkout, 'charge_amount_mismatch', checkout.status, checkout.status, { paymentId: record.id, amountMinor, expectedAmountMinor: expectedMinor, cycle })
      return { changed: true, checkout, access: null, followUps: [], payment: record, note: 'amount_mismatch' }
    }
  } else if (amountMinor < checkout.amountMinor) {
    // Never extend a plan for less than its price; the team reviews it from the audit trail.
    await auditCheckout(store, actor, checkout, 'charge_amount_mismatch', checkout.status, checkout.status, { paymentId: record.id, amountMinor })
    return { changed: true, checkout, access: null, followUps: [], payment: record, note: 'amount_mismatch' }
  }

  const paidThrough = time(checkout.paidThroughAt)
  // The due date: Cashfree's schedule date, else the one stored when the app raised the charge, else when the plan
  // expected its next payment.
  const dueAt = time(payment.scheduledFor) ?? time(record.scheduledFor) ?? time(checkout.nextChargeAt)
  const periodStart = later(periodAnchor(chargedAt, dueAt), paidThrough)!
  const periodEnd = addInterval(periodStart, checkout.interval)
  record = await store.updatePayment(record.id, { periodStart: iso(periodStart), periodEnd: iso(periodEnd), paidAt: iso(chargedAt) })

  const linked = await store.getAccessByProviderSubscriptionId(checkout.providerSubscriptionId)
  if (checkout.status === 'replaced' && !isCurrent(linked, now)) {
    // Owner (31 Dec, after review): the earlier mandate's payment landed after the new setup that replaced it was approved
    // (any replacement of an auto-renewing mandate: a first charge date sent, a start on the paid-to date, monthly to
    // yearly; not a coupon checkout). It pays the period after what the plan is paid to (the new mandate's own payment
    // then pays the one after that), never the same period twice, and the team is told so it can consider a refund.
    const replacement = await store.findOpenReplacement(checkout.id)
    const replacementAccess = replacement ? await store.getAccessByProviderSubscriptionId(replacement.providerSubscriptionId) : null
    if (replacement && !isCouponCheckout(replacement) && isCurrent(replacementAccess, now)) {
      const creditedStart = later(periodStart, time(replacement.paidThroughAt))!
      const creditedEnd = addInterval(creditedStart, checkout.interval)
      record = await store.updatePayment(record.id, { periodStart: iso(creditedStart), periodEnd: iso(creditedEnd) })
      const credited = await store.updateCheckout(replacement.id, { paidThroughAt: iso(later(time(replacement.paidThroughAt), creditedEnd)!) })
      const extended = await store.updateAccess(replacementAccess.id, {
        periodEndsAt: iso(later(time(replacementAccess.periodEndsAt), replacementAccess.cancelAtPeriodEnd ? creditedEnd : autoRenewAccessUntil(creditedEnd))!),
      })
      await auditAccess(store, actor, extended, 'period_paid', replacementAccess.status, { paymentId: record.id, periodStart: iso(creditedStart), periodEnd: iso(creditedEnd), paidBy: checkout.id })
      await auditCheckout(store, actor, checkout, 'charge_on_replaced_mandate_credited', checkout.status, checkout.status, {
        paymentId: record.id, creditedTo: credited.id, periodStart: iso(creditedStart), periodEnd: iso(creditedEnd),
      })
      return {
        changed: true, checkout, access: extended, payment: record, note: 'replaced_mandate_charged_credited',
        followUps: [{ kind: 'attention', checkoutId: checkout.id, reason: 'charge_on_replaced_mandate_credited' }],
      }
    }
    // Money taken on a mandate we already replaced. Keep it on record for a refund review
    // instead of extending the plan twice.
    await auditCheckout(store, actor, checkout, 'charge_on_replaced_mandate', checkout.status, checkout.status, { paymentId: record.id })
    // Owner (31 Dec): a new setup set aside because the earlier payment went through must never be charged; if Cashfree
    // charged it before it could be cancelled, the team is told (and the billing job keeps cancelling it).
    const followUps: LedgerFollowUp[] = isSetAsideForEarlierPayment(checkout) ? [{ kind: 'attention', checkoutId: checkout.id, reason: 'charge_on_set_aside_mandate' }] : []
    return { changed: true, checkout, access: null, followUps, payment: record, note: 'replaced_mandate_charged' }
  }
  if ((checkout.status === 'cancelled' || checkout.status === 'ended') && !linked && !checkout.paidThroughAt) {
    // Owner (30 Nov): money taken on a mandate that was closed before it ever gave access, e.g. the setup the
    // member abandoned with "Start again" and then approved late. Kept for a refund review; it never starts a
    // second plan or takes the plan over from the member's new mandate.
    await auditCheckout(store, actor, checkout, 'charge_on_closed_mandate', checkout.status, checkout.status, { paymentId: record.id })
    return { changed: true, checkout, access: null, followUps: [], payment: record, note: 'closed_mandate_charged' }
  }

  checkout = await store.updateCheckout(checkout.id, {
    paidThroughAt: iso(later(paidThrough, periodEnd)!),
    nextChargeAt: iso(periodEnd),
    failureReason: null,
    ...(checkout.status === 'on_hold' || checkout.status === 'created' || checkout.status === 'pending_approval'
      ? { status: 'active' as const, activatedAt: checkout.activatedAt ?? iso(now) }
      : {}),
  })

  const autoRenew = !isClosed(checkout.status) && checkout.status !== 'paused'
  const accessUntil = autoRenew ? autoRenewAccessUntil(periodEnd) : periodEnd
  if (isCurrent(linked, now)) {
    const updated = await store.updateAccess(linked.id, {
      status: 'active',
      periodStartedAt: iso(periodStart),
      periodEndsAt: iso(later(time(linked.periodEndsAt), accessUntil)!),
      cancelAtPeriodEnd: !autoRenew,
    })
    await auditAccess(store, actor, updated, 'period_paid', linked.status, { paymentId: record.id, periodStart: iso(periodStart), periodEnd: iso(periodEnd) })
    return { changed: true, checkout, access: updated, followUps: [], payment: record }
  }

  const { access, replaced } = await attachAccess(store, checkout, { now, periodStartedAt: periodStart, accessUntil, actor, status: 'active' })
  let finalAccess = access
  if (!autoRenew && !access.cancelAtPeriodEnd) finalAccess = await store.updateAccess(access.id, { cancelAtPeriodEnd: true })
  await auditAccess(store, actor, finalAccess, 'period_paid', null, { paymentId: record.id, periodStart: iso(periodStart), periodEnd: iso(periodEnd) })
  const followUps = await retireReplaced(store, actor, replaced, checkout)
  return { changed: true, checkout, access: finalAccess, followUps, payment: record }
}

/**
 * Our own cancellation (member "Cancel auto-renew", or admin), applied after Cashfree
 * accepted the CANCEL. Access continues to the paid-through date unless endNow.
 */
export async function applyCancellation(store: BillingStore, checkoutId: string, input: { now: Now; actor: LedgerActor; endNow?: boolean; reason: string }): Promise<LedgerResult | null> {
  const result = await applyMandateUpdate(store, checkoutId, {
    providerStatus: 'CANCELLED',
    occurredAt: input.now,
    fromApi: true,
  }, input.now, input.actor)
  if (!result || !input.endNow) return result
  const access = result.access ?? await store.getCurrentAccess(result.checkout.subject, input.now)
  if (!access || !isCurrent(access, input.now) || access.providerSubscriptionId !== result.checkout.providerSubscriptionId) return result
  const ended = await store.updateAccess(access.id, { status: 'cancelled', cancelAtPeriodEnd: true, periodEndsAt: iso(input.now) })
  await auditAccess(store, input.actor, ended, 'access_ended', access.status, { reason: input.reason })
  return { ...result, changed: true, access: ended }
}

/** Daily tidy-up: rows whose paid period (and grace) is over become expired. */
export async function expireAllLapsedAccess(store: BillingStore, now: Now) {
  const expired = await store.expireLapsedAccess(null, now)
  for (const row of expired) await auditAccess(store, { type: 'system' }, row, 'access_expired', 'active', { reason: 'period_ended' })
  return expired.length
}
