import type { PlanTrials2027 } from '@/features/site-settings/schemas'
import { chargeAmountForCycle, hasStoredDiscount } from './plan-coupons'
import {
  addDays,
  mandateTrialEndsAt,
  MANDATE_TRIAL_REMINDER_DAYS,
  MANDATE_TRIALS_FROM,
  trialDaysLeft,
  trialEndsAt,
  planForSubject,
  PLAN_LABELS,
  TRIAL_MONTHS,
  TRIAL_REMINDER_DAYS,
  type BillingInterval,
  type BillingSubject,
} from './plans'
import {
  CLOSED_CHECKOUT_STATUSES,
  CURRENT_ACCESS_STATUSES,
  TRIAL_BILLING_PROVIDER,
  type AccessRecord,
  type BillingStore,
  type CheckoutRecord,
  type LedgerActor,
  type TrialRecord,
  type TrialTerms,
} from './subscription-types'

/**
 * Free trial rules. Every function runs inside ONE database transaction (the store is
 * bound to it) and locks the member / organization first, like subscription-ledger.ts.
 *
 * A trial is an account_subscriptions row with status 'trialing' and billing_provider
 * 'trial', so entitlements, plan visibility and the hourly expiry sweep treat it like any
 * current plan, plus a public.plan_trials row that remembers the trial forever: one trial
 * per member and per organization, ever (unique indexes back this up).
 *
 * Nobody pays anything during the trial. Choosing a paid plan while it runs schedules the
 * mandate's first charge for the day the trial ends (subscription-service.startCheckout);
 * when Cashfree approves that mandate the ledger converts the trialing row in place
 * (attachAccess never shortens access). When the trial ends without a plan the row
 * expires like any lapsed plan and Pro-only content is hidden, never deleted.
 *
 * Auto-pay trials (owner, 10 Dec): from MANDATE_TRIALS_FROM (1 Jan 2027 00:00 IST), and before it for the early-access
 * test subjects, a trial is one month and starts only once an auto-pay mandate is approved at checkout
 * (subscription-service.startCheckout with `trial`). Its plan_trials row has terms 'mandate' and the checkout's id; the
 * access row is the mandate's own 'cashfree' row, covered until the free-until date like coupon free time
 * (subscription-ledger.activate), and the first payment is taken by Cashfree on that date. Trials started on the old
 * terms ('no_payment') keep them.
 */

/**
 * Why a trial cannot start: already_used / plan_current (eligibility), outside_india (the auto-pay trial is not
 * offered outside India while that switch is off), mandate_required (only the auto-pay trial is offered now; the
 * no-payment trial can no longer be started), mandate_not_offered (the auto-pay trial is not offered yet).
 */
export type TrialUnavailableReason = 'already_used' | 'plan_current' | 'outside_india' | 'mandate_required' | 'mandate_not_offered'

export class TrialNotAvailableError extends Error {
  constructor(readonly code: TrialUnavailableReason) {
    super(`trial_${code}`)
    this.name = 'TrialNotAvailableError'
  }
}

/** Admin: an auto-pay trial's end is the mandate's first charge date at Cashfree, so it is never moved or ended here. */
export class TrialManagedByMandateError extends Error {
  constructor() {
    super('trial_managed_by_mandate')
    this.name = 'TrialManagedByMandateError'
  }
}

export class TrialNotRunningError extends Error {
  constructor() {
    super('trial_not_running')
    this.name = 'TrialNotRunningError'
  }
}

function iso(date: Date) {
  return date.toISOString()
}

export function trialProviderId(trialId: string) {
  return `trial_${trialId}`
}

function actorFields(actor: LedgerActor) {
  return { actorType: actor.type, actorProfileId: actor.profileId ?? null }
}

function subjectAudit(subject: BillingSubject) {
  return subject.kind === 'profile' ? { profileId: subject.profileId } : { companyId: subject.companyId }
}

async function auditTrial(store: BillingStore, actor: LedgerActor, trial: TrialRecord, action: string, details: Record<string, unknown> = {}) {
  await store.audit({
    ...actorFields(actor),
    subjectType: 'plan_trial',
    subjectId: trial.id,
    action,
    amountMinor: 0,
    currency: 'INR',
    provider: TRIAL_BILLING_PROVIDER,
    details: { ...subjectAudit(trial.subject), plan: trial.planCode, endsAt: trial.endsAt, ...details },
  })
}

/** Can this subject start a free trial right now? Pure: the billing page uses it too. */
export function trialEligibility(input: { trial: TrialRecord | null; currentAccess: AccessRecord | null }) {
  if (input.trial) return { eligible: false as const, reason: 'already_used' as const }
  if (input.currentAccess) return { eligible: false as const, reason: 'plan_current' as const }
  return { eligible: true as const, reason: null }
}

export type TrialOffer =
  /** The auto-pay trial: it ends (and the first payment is taken) at endsAt, fixed when the checkout starts. */
  | { kind: 'mandate'; endsAt: Date }
  /** The old trial: no payment details, TRIAL_MONTHS of the plan from now. */
  | { kind: 'no_payment'; endsAt: Date }
  | { kind: 'none'; reason: 'already_used' | 'plan_current' | 'outside_india' }

/** Is this member / organization one of the early-access test subjects (plan_trials_2027)? */
export function isEarlyAccessSubject(subject: BillingSubject, settings: Pick<PlanTrials2027, 'earlyAccessProfileIds' | 'earlyAccessCompanyIds'>) {
  const id = (subject.kind === 'profile' ? subject.profileId : subject.companyId).toLowerCase()
  const list = subject.kind === 'profile' ? settings.earlyAccessProfileIds : settings.earlyAccessCompanyIds
  return list.some((entry) => entry.toLowerCase() === id)
}

/**
 * Which free trial this subject is offered at `now`. Pure: the checkout, the old trial start and the billing page all
 * use it.
 * - One trial ever, and never while a plan is current (trialEligibility): none.
 * - From MANDATE_TRIALS_FROM, or before it for an early-access subject: the auto-pay trial, one calendar month from
 *   now. An early-access subject before the date gets settings.testTrialDays days instead when that is set (2-31).
 *   Outside India, while settings.trialsOutsideIndia is off: none.
 * - Before the date, for everyone else: the no-payment trial exactly as today, whatever their country.
 */
export function trialOffer(input: {
  subject: BillingSubject
  now: Date
  settings: Pick<PlanTrials2027, 'earlyAccessProfileIds' | 'earlyAccessCompanyIds' | 'testTrialDays' | 'trialsOutsideIndia'>
  outsideIndia: boolean
  trial: TrialRecord | null
  currentAccess: AccessRecord | null
}): TrialOffer {
  const eligibility = trialEligibility({ trial: input.trial, currentAccess: input.currentAccess })
  if (!eligibility.eligible) return { kind: 'none', reason: eligibility.reason }
  const beforeSwitch = input.now.getTime() < MANDATE_TRIALS_FROM.getTime()
  const early = isEarlyAccessSubject(input.subject, input.settings)
  if (beforeSwitch && !early) return { kind: 'no_payment', endsAt: trialEndsAt(input.now, planForSubject(input.subject)) }
  if (input.outsideIndia && !input.settings.trialsOutsideIndia) return { kind: 'none', reason: 'outside_india' }
  const testDays = beforeSwitch && early ? input.settings.testTrialDays : null
  // The schema allows 2-31 days; clamped again so a first charge is never less than SCHEDULED_START_MIN_MS away.
  const endsAt = typeof testDays === 'number' && Number.isFinite(testDays)
    ? addDays(input.now, Math.min(31, Math.max(2, Math.round(testDays))))
    : mandateTrialEndsAt(input.now)
  return { kind: 'mandate', endsAt }
}

/** The trial's own access row, while it is still the row that grants the plan. */
export async function trialAccess(store: BillingStore, trial: TrialRecord, now: Date) {
  const current = await store.getCurrentAccess(trial.subject, now)
  return current && current.billingProvider === TRIAL_BILLING_PROVIDER && current.providerSubscriptionId === trialProviderId(trial.id)
    ? current
    : null
}

/**
 * Starts the subject's no-payment free trial: TRIAL_MONTHS of the plan from now, no payment details.
 * Throws TrialNotAvailableError when they already had one or already have a current plan, and ('mandate_required')
 * whenever the no-payment trial is not what they are offered: from MANDATE_TRIALS_FROM for everyone, and before it for
 * the early-access subjects in `settings` (default: nobody early).
 */
export async function startTrial(store: BillingStore, input: {
  subject: BillingSubject
  actor: LedgerActor
  now: Date
  settings?: Pick<PlanTrials2027, 'earlyAccessProfileIds' | 'earlyAccessCompanyIds' | 'testTrialDays' | 'trialsOutsideIndia'>
}) {
  await store.lockSubject(input.subject)
  const offer = trialOffer({
    subject: input.subject,
    now: input.now,
    settings: input.settings ?? { earlyAccessProfileIds: [], earlyAccessCompanyIds: [], testTrialDays: null, trialsOutsideIndia: false },
    // The country rule is only about the auto-pay trial; the no-payment trial never depended on it.
    outsideIndia: false,
    trial: await store.getTrial(input.subject),
    currentAccess: await store.getCurrentAccess(input.subject, input.now),
  })
  if (offer.kind === 'none') throw new TrialNotAvailableError(offer.reason)
  if (offer.kind !== 'no_payment') throw new TrialNotAvailableError('mandate_required')

  const plan = planForSubject(input.subject)
  const endsAt = trialEndsAt(input.now, plan)
  // Frees the "one current row per subject" slot from any lapsed row before inserting.
  await store.expireLapsedAccess(input.subject, input.now)
  const trial = await store.insertTrial({
    subject: input.subject,
    planCode: plan,
    startedBy: input.actor.profileId ?? null,
    startedAt: iso(input.now),
    endsAt: iso(endsAt),
  })
  const access = await store.insertAccess({
    subject: input.subject,
    planCode: plan,
    status: 'trialing',
    billingProvider: TRIAL_BILLING_PROVIDER,
    providerSubscriptionId: trialProviderId(trial.id),
    periodStartedAt: iso(input.now),
    periodEndsAt: iso(endsAt),
    cancelAtPeriodEnd: false,
  })
  await auditTrial(store, input.actor, trial, 'trial_started', { months: TRIAL_MONTHS[plan], accessId: access.id })
  return { trial, access }
}

/** Admin: move the end of a running trial (later or earlier, never before now). */
export async function extendTrial(store: BillingStore, input: { trialId: string; endsAt: Date; actor: LedgerActor; now: Date }) {
  const trial = await store.getTrialById(input.trialId)
  if (trial?.terms === 'mandate') throw new TrialManagedByMandateError()
  if (!trial || trial.endedAt) throw new TrialNotRunningError()
  await store.lockSubject(trial.subject)
  const access = await trialAccess(store, trial, input.now)
  if (!access) throw new TrialNotRunningError()
  const endsAt = input.endsAt.getTime() > input.now.getTime() ? input.endsAt : addDays(input.now, 1)
  const updated = await store.updateTrial(trial.id, {
    endsAt: iso(endsAt),
    extendedBy: input.actor.profileId ?? null,
    extendedAt: iso(input.now),
    // A reminder for a window that is now in the future again should go out once more.
    ...(trialDaysLeft(input.now, endsAt) > 7 ? { reminder7dSentAt: null } : {}),
    ...(trialDaysLeft(input.now, endsAt) > 1 ? { reminder1dSentAt: null } : {}),
  })
  const updatedAccess = await store.updateAccess(access.id, { periodEndsAt: iso(endsAt) })
  await auditTrial(store, input.actor, updated, 'trial_extended', { previousEndsAt: trial.endsAt, accessId: updatedAccess.id })
  return { trial: updated, access: updatedAccess }
}

/** Admin: end a running trial now. The account returns to the free plan at once. */
export async function endTrial(store: BillingStore, input: { trialId: string; actor: LedgerActor; now: Date }) {
  const trial = await store.getTrialById(input.trialId)
  if (trial?.terms === 'mandate') throw new TrialManagedByMandateError()
  if (!trial || trial.endedAt) throw new TrialNotRunningError()
  await store.lockSubject(trial.subject)
  const access = await trialAccess(store, trial, input.now)
  if (!access) throw new TrialNotRunningError()
  const updated = await store.updateTrial(trial.id, { endsAt: iso(input.now), endedAt: iso(input.now), endedReason: 'admin_ended' })
  const endedAccess = await store.updateAccess(access.id, { status: 'expired', periodEndsAt: iso(input.now) })
  await auditTrial(store, input.actor, updated, 'trial_ended', { reason: 'admin_ended', accessId: endedAccess.id })
  return { trial: updated, access: endedAccess }
}

/**
 * Closes the plan_trials record of a trial whose end date has passed. Idempotent.
 * - 'no_payment' (old terms, unchanged): 'converted' when the subject moved on to a Cashfree mandate, otherwise
 *   'expired' (the access row was or will be expired by expireLapsedAccess).
 * - 'mandate': 'converted' once its checkout has a successful charge (the first payment, taken when the trial ends);
 *   'expired' once the mandate is closed (cancelled, ended or replaced) or its access has lapsed (a failed first charge
 *   after its grace). Otherwise it stays open: the first charge may still be on its way.
 */
export async function closeTrialRecord(store: BillingStore, trial: TrialRecord, now: Date) {
  if (trial.endedAt || Date.parse(trial.endsAt) > now.getTime()) return trial
  let converted: boolean
  if (trial.terms === 'mandate') {
    await store.lockSubject(trial.subject)
    const outcome = await mandateTrialOutcome(store, trial, now)
    if (outcome === 'open') return trial
    converted = outcome === 'converted'
  } else {
    const current = await store.getCurrentAccess(trial.subject, now)
    converted = Boolean(current && current.billingProvider !== TRIAL_BILLING_PROVIDER)
  }
  const updated = await store.updateTrial(trial.id, { endedAt: iso(now), endedReason: converted ? 'converted' : 'expired' })
  await auditTrial(store, { type: 'system' }, updated, 'trial_closed', { reason: updated.endedReason, terms: updated.terms })
  return updated
}

async function mandateTrialOutcome(store: BillingStore, trial: TrialRecord, now: Date): Promise<'converted' | 'expired' | 'open'> {
  const checkout = trial.checkoutId ? await store.getCheckout(trial.checkoutId) : null
  if (!checkout) return 'expired'
  // Nothing is charged on a trial checkout before the trial ends, so any successful charge is its first payment.
  if (await store.hasSuccessfulChargeAfter(checkout.id, new Date(trial.startedAt))) return 'converted'
  if (CLOSED_CHECKOUT_STATUSES.includes(checkout.status)) return 'expired'
  const access = await store.getAccessByProviderSubscriptionId(checkout.providerSubscriptionId)
  const end = access?.periodEndsAt ? Date.parse(access.periodEndsAt) : null
  const current = Boolean(access && CURRENT_ACCESS_STATUSES.includes(access.status) && (end === null || end > now.getTime()))
  return current ? 'open' : 'expired'
}

/**
 * Auto-pay free trials: called by the ledger, under the subject's lock, when a trial checkout's mandate is approved.
 * Writes the subject's one plan_trials row (terms 'mandate', this checkout, ending at its fixed free-until date).
 * When the subject already has a trial (a race: two trial checkouts, or another trial started meanwhile), nothing is
 * written and 'trial_already_used' is audited; the checkout carries on (its first charge date is fixed at Cashfree).
 */
export async function recordMandateTrial(store: BillingStore, checkout: CheckoutRecord, input: { trialUntil: Date; now: Date; actor: LedgerActor }) {
  const existing = await store.getTrial(checkout.subject)
  if (existing) {
    if (existing.checkoutId === checkout.id) return existing
    await auditTrial(store, input.actor, existing, 'trial_already_used', { checkoutId: checkout.id, existingTerms: existing.terms })
    return null
  }
  const trial = await store.insertTrial({
    subject: checkout.subject,
    planCode: checkout.planCode,
    startedBy: checkout.createdBy,
    startedAt: iso(input.now),
    endsAt: iso(input.trialUntil),
    terms: 'mandate',
    checkoutId: checkout.id,
  })
  await auditTrial(store, input.actor, trial, 'trial_started', { terms: 'mandate', checkoutId: checkout.id })
  return trial
}

/**
 * What a reminder needs to word itself: the trial's terms and, for an auto-pay trial, the first payment the mandate
 * will take (its amount, interval and date; `discounted` for a 1–99% coupon's first payment, `couponFreeTime` when a
 * free-time coupon runs on after the trial, so the first payment is later than the trial end). The wording lives in
 * trial-emails.ts (auto-pay trials) and trialReminderCopy below (no-payment trials).
 */
export type TrialReminder = {
  trial: TrialRecord
  /** 7 or 3 days before an auto-pay trial's first payment (MANDATE_TRIAL_REMINDER_DAYS); 7 or 1 for an old trial. */
  days: 7 | 3 | 1
  daysLeft: number
  terms: TrialTerms
  firstCharge: { amountMinor: number; interval: BillingInterval; on: string | null; discounted: boolean; couponFreeTime: boolean } | null
}

/**
 * Which reminders a still-open trial is due for at `now`.
 * - 'no_payment' (old terms, unchanged): 7 days and 1 day (TRIAL_REMINDER_DAYS) before the trial ends.
 * - 'mandate' (owner 13 Dec; Terms: "We email you 7 days and 3 days before" the first payment): 7 days and 3 days
 *   (MANDATE_TRIAL_REMINDER_DAYS) before the mandate's first charge,
 *   which is the trial end, or later when a free-time coupon runs on after the trial. Its trial record stays open past
 *   the trial end until that charge succeeds (closeTrialRecord), so the sweep still reaches it. A mandate that is closed
 *   (cancelled, ended or replaced: no charge is coming), or a checkout that is not known, gets none.
 */
export function dueTrialReminders(trial: TrialRecord, now: Date, context: { checkout?: CheckoutRecord | null } = {}): TrialReminder[] {
  if (trial.endedAt) return []
  const checkout = trial.terms === 'mandate' ? context.checkout ?? null : null
  if (trial.terms === 'mandate' && (!checkout || checkout.id !== trial.checkoutId || CLOSED_CHECKOUT_STATUSES.includes(checkout.status))) return []
  const firstCharge = checkout
    ? {
      amountMinor: chargeAmountForCycle(checkout, 1),
      interval: checkout.interval,
      on: trialFirstChargeOn(checkout),
      discounted: hasStoredDiscount(checkout),
      couponFreeTime: Boolean(checkout.couponFreeUntil && (!checkout.trialUntil || Date.parse(checkout.couponFreeUntil) > Date.parse(checkout.trialUntil))),
    }
    : null
  const target = new Date(trial.terms === 'mandate' && firstCharge?.on ? firstCharge.on : trial.endsAt)
  if (Number.isNaN(target.getTime()) || target.getTime() <= now.getTime()) return []
  const daysLeft = trialDaysLeft(now, target)
  const due: TrialReminder[] = []
  for (const days of trialReminderWindows(trial.terms)) {
    const sentAt = reminderSentAt(trial, days)
    if (sentAt || daysLeft > days) continue
    due.push({ trial, days, daysLeft, terms: trial.terms, firstCharge })
  }
  // Only the most urgent window: a trial started with 5 days left gets the 1-day (auto-pay: 3-day) reminder later, not
  // both at once.
  return due.length ? [due[due.length - 1]!] : []
}

/** The reminder windows of a trial on these terms: 7 and 3 days for an auto-pay trial, 7 and 1 for an old one. */
export function trialReminderWindows(terms: TrialTerms): readonly (7 | 3 | 1)[] {
  return terms === 'mandate' ? MANDATE_TRIAL_REMINDER_DAYS : TRIAL_REMINDER_DAYS
}

/**
 * When the reminder of this window was sent. The second window (1 day for an old trial, 3 days for an auto-pay trial)
 * is kept in plan_trials.reminder_1d_sent_at for both: a trial has one set of terms, so the column is never shared.
 */
export function reminderSentAt(trial: Pick<TrialRecord, 'reminder7dSentAt' | 'reminder1dSentAt'>, days: 7 | 3 | 1) {
  return days === 7 ? trial.reminder7dSentAt : trial.reminder1dSentAt
}

/** The patch that marks a window's reminder sent (see reminderSentAt). */
export function reminderSentPatch(days: 7 | 3 | 1, at: Date) {
  return days === 7 ? { reminder7dSentAt: iso(at) } : { reminder1dSentAt: iso(at) }
}

/**
 * The first payment of an auto-pay trial's mandate: the date the ledger set when it was approved (the later of the
 * trial end and a free-time coupon's end), else the scheduled start fixed at checkout, else the trial end.
 */
export function trialFirstChargeOn(checkout: Pick<CheckoutRecord, 'nextChargeAt' | 'startsAt' | 'trialUntil'>) {
  return checkout.nextChargeAt ?? checkout.startsAt ?? checkout.trialUntil ?? null
}

/**
 * The in-app notice's dedupe key: one per trial and window, "plan_trial_ending:7d:<id>", "plan_trial_ending:1d:<id>"
 * for an old trial, "plan_trial_ending:3d:<id>" for an auto-pay trial's 3-day reminder (never an old 1-day key).
 */
export function trialReminderDedupeKey(trial: Pick<TrialRecord, 'id'>, days: 7 | 3 | 1) {
  return `plan_trial_ending:${days}d:${trial.id}`
}

/** The reminder of a 'no_payment' trial (old terms): today's wording, word for word. */
export function trialReminderCopy(trial: TrialRecord, reminder: Pick<TrialReminder, 'days' | 'daysLeft'>) {
  const plan = PLAN_LABELS[trial.planCode]
  const when = reminder.daysLeft <= 1 ? 'tomorrow' : `in ${reminder.daysLeft} days`
  return {
    dedupeKey: trialReminderDedupeKey(trial, reminder.days),
    subject: `Your ${plan} free trial ends ${when}`,
    text: `Your ${plan} free trial ends ${when}. Choose a plan to keep ${plan}; the first payment is only taken on the day the trial ends. If you do nothing, your account returns to the free plan and anything published with ${plan} is locked, not deleted.`,
  }
}
