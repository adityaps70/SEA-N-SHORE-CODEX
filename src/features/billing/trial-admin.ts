import { MANDATE_TRIALS_FROM, trialDaysLeft } from './plans'
import type { AdminTrialRow } from './subscription-repository'
import { CLOSED_CHECKOUT_STATUSES, CURRENT_ACCESS_STATUSES, type CheckoutRecord, type CheckoutStatus, type PaymentRecord, type TrialTerms } from './subscription-types'

/**
 * Auto-pay free trials (owner, 10 Dec), Admin › Billing: pure helpers for the "Free trials from 1 Jan 2027" panel and
 * the free trials list. No database or request code here, so each rule is tested on its own.
 */

/** The switch moment as administrators read it, e.g. "1 Jan 2027, 00:00 IST" (fixed in code: MANDATE_TRIALS_FROM). */
export function formatSwitchMoment(at: Date = MANDATE_TRIALS_FROM) {
  const text = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata',
  }).format(at)
  return `${text} IST`
}

/** Is the auto-pay trial the trial everyone is offered at `now`? */
export function mandateTrialsInEffect(now: Date) {
  return now.getTime() >= MANDATE_TRIALS_FROM.getTime()
}

export const TRIAL_TYPE_LABELS: Record<TrialTerms, string> = {
  mandate: 'Auto-pay trial',
  no_payment: 'No-payment trial (old terms)',
}

/** The free trials list filter (?trials=…): all, auto-pay or no-payment. */
export const TRIAL_TYPE_FILTERS = [
  { value: null, param: null, label: 'All trials' },
  { value: 'mandate', param: 'auto-pay', label: 'Auto-pay' },
  { value: 'no_payment', param: 'no-payment', label: 'No-payment' },
] as const satisfies ReadonlyArray<{ value: TrialTerms | null; param: string | null; label: string }>

/** The trial type a ?trials= value asks for; anything else is every trial. */
export function parseTrialTypeFilter(value: string | null | undefined): TrialTerms | null {
  return TRIAL_TYPE_FILTERS.find((filter) => filter.param !== null && filter.param === value)?.value ?? null
}

/** How long after the first trial payment turning auto-renew off is marked for a hand refund (refundWindow48h). */
export const REFUND_WINDOW_MS = 48 * 60 * 60 * 1000

function time(value: string | null | undefined) {
  if (!value) return null
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : parsed
}

/**
 * When auto-renew was turned off on an auto-pay trial's mandate. The ledger turns auto-renew off only by closing or
 * pausing the mandate (subscription-ledger endMandate), so:
 * - cancelled or ended: the checkout's cancelled_at. It is written once, in the same transaction that closes the
 *   mandate (the member's or an administrator's "Cancel auto-renew", or Cashfree's own cancellation), and never
 *   overwritten, so it is the most reliable time we keep.
 * - paused: the time of the checkout's latest 'mandate_paused' payment audit event (pausing keeps cancelled_at empty).
 * - replaced (a plan change carried the subscription to a new mandate) or still open: auto-renew was not turned off.
 */
export function autoRenewOffAt(checkout: Pick<CheckoutRecord, 'status' | 'cancelledAt'> | null, pausedAt: string | null = null): string | null {
  if (!checkout) return null
  if (checkout.status === 'cancelled' || checkout.status === 'ended') return checkout.cancelledAt
  if (checkout.status === 'paused') return pausedAt
  return null
}

/**
 * The day an auto-pay trial's first payment is (or was) due. Before it is paid: the mandate's next charge date, else
 * its start date (the free-until date fixed at checkout), else the free-until date. Once paid, next_charge_at has
 * moved on to the following period, so the payment's own scheduled date (else the start date) is used.
 */
export function firstChargeOn(checkout: Pick<CheckoutRecord, 'nextChargeAt' | 'startsAt' | 'trialUntil'>, firstPayment: Pick<PaymentRecord, 'status' | 'scheduledFor'> | null) {
  if (firstPayment?.status === 'success') return firstPayment.scheduledFor ?? checkout.startsAt ?? checkout.trialUntil ?? null
  return checkout.nextChargeAt ?? checkout.startsAt ?? checkout.trialUntil ?? null
}

/**
 * The 48-hour refund marker (owner, 10 Dec; refundWindow48h): an auto-pay trial whose first payment succeeded and whose
 * auto-renew was turned off at most 48 hours after that payment. Turning it off before the payment never counts (no
 * payment was taken). Only a marker: refunds are made by hand.
 */
export function withinRefundWindow(input: { enabled: boolean; firstPaidAt: string | null; autoRenewOffAt: string | null }) {
  if (!input.enabled) return false
  const paid = time(input.firstPaidAt)
  const off = time(input.autoRenewOffAt)
  if (paid === null || off === null) return false
  return off >= paid && off - paid <= REFUND_WINDOW_MS
}

/**
 * Owner (13 Dec): an auto-pay trial whose first payment succeeded although auto-renew had already been turned off
 * before it (Cashfree could not stop a payment whose pre-debit notice had gone out). Shown whatever the 48-hour refund
 * switch says, and only a marker: there is no refund button. Equal times are not "after" (withinRefundWindow covers
 * auto-renew turned off at or after the payment).
 */
export function chargedAfterAutoRenewOff(input: { firstPaidAt: string | null; autoRenewOffAt: string | null }) {
  const paid = time(input.firstPaidAt)
  const off = time(input.autoRenewOffAt)
  if (paid === null || off === null) return false
  return off < paid
}

/** The list's words for chargedAfterAutoRenewOff. */
export const CHARGED_AFTER_AUTO_RENEW_OFF_LABEL = 'Charged after auto-renew was turned off'

const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/**
 * The account id in what an administrator pasted: the id itself, or an admin link that contains it (for example
 * /admin/users/<id>). Lower case; null when there is none.
 */
export function accountIdFromText(text: string | null | undefined) {
  if (typeof text !== 'string') return null
  return text.trim().match(UUID_IN_TEXT)?.[0]?.toLowerCase() ?? null
}

/** A time for the trials list, always in India time, e.g. "2 Jan 2027, 10:30 IST". */
export function formatIstTime(value: string | null | undefined) {
  const at = time(value)
  return at === null ? null : formatSwitchMoment(new Date(at))
}

type Tone = 'success' | 'info' | 'warning' | 'neutral'

/** The mandate (checkout) status of an auto-pay trial, in the words the coupon uses list uses. */
export const MANDATE_STATUS_LABELS: Record<CheckoutStatus, { label: string; tone: Tone }> = {
  created: { label: 'Setting up', tone: 'info' },
  pending_approval: { label: 'Bank approving', tone: 'info' },
  active: { label: 'Approved', tone: 'success' },
  on_hold: { label: 'Approved (payment failed)', tone: 'warning' },
  failed: { label: 'Not approved', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  ended: { label: 'Ended', tone: 'neutral' },
  replaced: { label: 'Replaced', tone: 'neutral' },
  paused: { label: 'Paused', tone: 'warning' },
}

export type AdminTrialSummary = {
  terms: TrialTerms
  typeLabel: string
  /** Still running: counted in "N running" (and, for a no-payment trial, extended or ended from the list). */
  running: boolean
  outcome: { label: string; tone: Tone }
  /** Extend / End trial are offered: a running no-payment trial only (auto-pay trials are refused by the server). */
  canChange: boolean
  autoPay: null | {
    freeUntil: string | null
    firstChargeOn: string | null
    /** The first successful charge, else the latest attempt (see AdminTrialRow.firstCharge). */
    firstCharge: PaymentRecord | null
    firstPaidAt: string | null
    autoRenewOffAt: string | null
    /** refundWindow48h is on and auto-renew was turned off within 48 hours of the first payment. */
    refundMarker: boolean
    /** The first payment succeeded after auto-renew had been turned off (chargedAfterAutoRenewOff), switch or not. */
    chargedAfterOff: boolean
  }
}

function isCurrentAccess(access: AdminTrialRow['access'], now: Date) {
  if (!access || !CURRENT_ACCESS_STATUSES.includes(access.status)) return false
  const end = time(access.periodEndsAt)
  return end === null || end > now.getTime()
}

/** What the free trials list shows for one trial at `now`. Pure. */
export function adminTrialSummary(row: Pick<AdminTrialRow, 'trial' | 'access' | 'checkout' | 'firstCharge' | 'pausedAt'>, input: { now: Date; refundWindow48h: boolean }): AdminTrialSummary {
  const { trial, access, checkout, firstCharge } = row
  const ends = time(trial.endsAt) ?? 0
  const daysLeft = trialDaysLeft(input.now, new Date(ends))
  const typeLabel = TRIAL_TYPE_LABELS[trial.terms]

  if (trial.terms !== 'mandate') {
    const running = access?.status === 'trialing' && !trial.endedAt && ends > input.now.getTime()
    const outcome = running
      ? { tone: 'info' as const, label: `Running · ${daysLeft} days left` }
      : trial.endedReason === 'converted' || (access && access.billingProvider !== 'trial')
        ? { tone: 'success' as const, label: 'Converted to a paid plan' }
        : trial.endedReason === 'admin_ended'
          ? { tone: 'neutral' as const, label: 'Ended by the team' }
          : { tone: 'neutral' as const, label: 'Ended' }
    return { terms: trial.terms, typeLabel, running, outcome, canChange: running, autoPay: null }
  }

  const paid = firstCharge?.status === 'success' ? firstCharge : null
  const firstPaidAt = paid ? paid.paidAt ?? paid.createdAt : null
  const offAt = autoRenewOffAt(checkout, row.pausedAt)
  const closed = Boolean(checkout && CLOSED_CHECKOUT_STATUSES.includes(checkout.status))
  const running = !trial.endedAt && !paid && !closed && ends > input.now.getTime() && isCurrentAccess(access, input.now)
  const outcome = trial.endedReason === 'converted' || paid
    ? { tone: 'success' as const, label: 'First payment taken' }
    : trial.endedReason === 'expired'
      ? { tone: 'neutral' as const, label: 'Ended without a payment' }
      : trial.endedReason === 'admin_ended'
        ? { tone: 'neutral' as const, label: 'Ended by the team' }
        : closed
          ? { tone: 'neutral' as const, label: 'Auto-renew turned off before the first payment' }
          : running
            ? { tone: 'info' as const, label: `Running · ${daysLeft} days left` }
            : { tone: 'warning' as const, label: 'Waiting for the first payment' }
  return {
    terms: trial.terms,
    typeLabel,
    running,
    outcome,
    canChange: false,
    autoPay: {
      freeUntil: checkout?.trialUntil ?? trial.endsAt,
      firstChargeOn: checkout ? firstChargeOn(checkout, firstCharge) : null,
      firstCharge,
      firstPaidAt,
      autoRenewOffAt: offAt,
      refundMarker: withinRefundWindow({ enabled: input.refundWindow48h, firstPaidAt, autoRenewOffAt: offAt }),
      chargedAfterOff: chargedAfterAutoRenewOff({ firstPaidAt, autoRenewOffAt: offAt }),
    },
  }
}
