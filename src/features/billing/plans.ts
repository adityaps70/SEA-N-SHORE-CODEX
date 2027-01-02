/**
 * Paid plans and their billing rules. Pure code, safe to import from client components.
 *
 * Access model (account_subscriptions.current_period_ends_at is the moment access stops,
 * see features/access/repository.ts):
 * - Paid through  = the end of the last period that was actually charged.
 * - Auto-renewing = access until paid through + RENEWAL_GRACE_DAYS, so the renewal charge
 *   has time to clear (UPI AutoPay retries for hours, eNACH debits take 1-2 working days).
 * - Past due      = a renewal failed: access until (the later of paid through and the
 *   failure) + RENEWAL_GRACE_DAYS while Cashfree retries.
 * - Auto-renew off = access until paid through, then the plan ends.
 */

import { formatMoney } from '@/features/payments/currency'
import { addCalendarMonths } from '@/lib/calendar-months'

export const PAID_PLAN_CODES = ['creator_pro', 'organization_pro'] as const
export type PaidPlanCode = typeof PAID_PLAN_CODES[number]

/** The intervals members can buy: every public price, price page, plan card and normal checkout. */
export const BILLING_INTERVALS = ['month', 'half_year', 'year'] as const
export type PublicBillingInterval = typeof BILLING_INTERVALS[number]

/**
 * Owner (2 Dec), for a supervised live test of Plan coupons Part B: a daily interval that only an ADMIN-ONLY test price
 * may use (plan_prices.admin_only, migration 0115 refuses 'day' for any other price). Never offered publicly.
 */
export const TEST_BILLING_INTERVAL = 'day' as const
export const ALL_BILLING_INTERVALS = [...BILLING_INTERVALS, TEST_BILLING_INTERVAL] as const
export type BillingInterval = typeof ALL_BILLING_INTERVALS[number]

export function isPublicBillingInterval(value: unknown): value is PublicBillingInterval {
  return typeof value === 'string' && (BILLING_INTERVALS as readonly string[]).includes(value)
}

/** How many monthly payments one payment of each interval replaces (the daily test interval replaces none). */
export const INTERVAL_MONTHS: Record<PublicBillingInterval, number> = { month: 1, half_year: 6, year: 12 }

/**
 * The prices Sea N Shore charges new subscribers, in paise: the ONE source of truth. The
 * database rows in plan_prices are seeded from this list by the round 9A migration (a
 * contract test keeps the two in step) and every page reads the active rows at runtime;
 * an admin can still replace a price, which only affects new subscribers.
 */
export const PLAN_PRICES: Record<PaidPlanCode, Partial<Record<BillingInterval, number>>> = {
  creator_pro: { month: 9900, year: 99900 },
  organization_pro: { month: 199900, half_year: 1000000, year: 1499900 },
}

/** Free trial length per plan, in months. One trial per member / organization, ever. */
export const TRIAL_MONTHS: Record<PaidPlanCode, number> = {
  creator_pro: 3,
  organization_pro: 2,
}

/**
 * Owner (10 Dec): from 1 January 2027 00:00 IST a free trial is MANDATE_TRIAL_MONTHS of the plan and starts only once
 * an auto-pay mandate is approved; the first payment is taken automatically when it ends. Before this moment everyone
 * except the early-access test subjects (site setting plan_trials_2027) keeps the no-payment trial; from it, nobody
 * can start a no-payment trial. Fixed here, not a setting.
 */
export const MANDATE_TRIALS_FROM = new Date('2026-12-31T18:30:00.000Z')
/** Length of an auto-pay (mandate) trial, in calendar months. */
export const MANDATE_TRIAL_MONTHS = 1

/** When an auto-pay trial whose checkout starts at `start` ends: one calendar month later (the first charge date). */
export function mandateTrialEndsAt(start: Date) {
  return addInterval(start, 'month', MANDATE_TRIAL_MONTHS)
}

/**
 * Days before a no-payment trial (old terms) ends on which a "choose a plan" reminder goes out. Those trials keep the
 * terms they were started on, so this stays [7, 1].
 */
export const TRIAL_REMINDER_DAYS = [7, 1] as const

/**
 * Owner (13 Dec): days before an auto-pay (mandate) trial's first payment on which its reminder goes out: "We email you
 * 7 days and 3 days before." The second reminder moved from 1 day to 3 days so it reaches members before the cancel-by
 * day (TRIAL_CANCEL_NOTICE_DAYS). The 3-day window reuses plan_trials.reminder_1d_sent_at (no migration): a trial is
 * either 'mandate' or 'no_payment', never both, so the column always means "the second, later reminder was sent".
 */
export const MANDATE_TRIAL_REMINDER_DAYS = [7, 3] as const

/**
 * Owner (13 Dec): Cashfree cannot reliably stop a first payment once its pre-debit notice has gone out (about a day
 * before), so a member pays nothing only by turning auto-renew off at least this many calendar days (IST) before the
 * first payment of an auto-pay trial.
 */
export const TRIAL_CANCEL_NOTICE_DAYS = 2

const IST_OFFSET_MS = 330 * 60_000

/** 00:00 IST of the India calendar day that `at` falls on. */
function istDayStart(at: Date) {
  const shifted = at.getTime() + IST_OFFSET_MS
  return new Date(shifted - (((shifted % DAY_MS) + DAY_MS) % DAY_MS) - IST_OFFSET_MS)
}

/**
 * The last day (00:00 IST of it; show it as a date only) on which turning auto-renew off stops an auto-pay trial's
 * first payment: TRIAL_CANCEL_NOTICE_DAYS calendar days before the first payment, e.g. 7 Feb 2027 for a 9 Feb 2027
 * charge. With a free-time coupon stacked after the trial, `firstChargeAt` is the coupon's (later) first charge.
 */
export function trialCancelBy(firstChargeAt: Date) {
  return new Date(istDayStart(firstChargeAt).getTime() - TRIAL_CANCEL_NOTICE_DAYS * DAY_MS)
}

/** True once the cancel-by day (IST) is over: turning auto-renew off now may no longer stop the first payment. */
export function pastTrialCancelBy(now: Date, firstChargeAt: Date) {
  return now.getTime() >= trialCancelBy(firstChargeAt).getTime() + DAY_MS
}

export const RENEWAL_GRACE_DAYS = 3
/** Before the first charge of a new mandate: access until the first charge date + grace. */
export const FIRST_CHARGE_FALLBACK_DAYS = 4

const DAY_MS = 24 * 60 * 60 * 1000

export const PLAN_LABELS: Record<PaidPlanCode, string> = {
  creator_pro: 'Creator Pro',
  organization_pro: 'Organization Pro',
}

export const INTERVAL_LABELS: Record<BillingInterval, { adjective: string; per: string; noun: string }> = {
  month: { adjective: 'Monthly', per: 'per month', noun: 'month' },
  half_year: { adjective: 'Half-yearly', per: 'per 6 months', noun: '6 months' },
  year: { adjective: 'Yearly', per: 'per year', noun: 'year' },
  // Admin-only test prices only.
  day: { adjective: 'Daily', per: 'per day', noun: 'day' },
}

/** Subject of a subscription: a member (Creator Pro) or an organization (Organization Pro). */
export type BillingSubject =
  | { kind: 'profile'; profileId: string }
  | { kind: 'company'; companyId: string }

export function planForSubject(subject: BillingSubject): PaidPlanCode {
  return subject.kind === 'profile' ? 'creator_pro' : 'organization_pro'
}

export function subjectKey(subject: BillingSubject) {
  return subject.kind === 'profile' ? `profile:${subject.profileId}` : `company:${subject.companyId}`
}

export function isPaidPlanCode(value: unknown): value is PaidPlanCode {
  return typeof value === 'string' && (PAID_PLAN_CODES as readonly string[]).includes(value)
}

/** Any interval a stored row may hold, the admin-only daily test interval included. */
export function isBillingInterval(value: unknown): value is BillingInterval {
  return typeof value === 'string' && (ALL_BILLING_INTERVALS as readonly string[]).includes(value)
}

/**
 * Adds one billing interval in UTC calendar terms. Month-end dates clamp to the last day
 * of the next month (31 Jan + 1 month = 28/29 Feb), like card and UPI mandates do. The
 * admin-only daily test interval adds whole days.
 */
export function addInterval(date: Date, interval: BillingInterval, count = 1): Date {
  if (interval === TEST_BILLING_INTERVAL) return addDays(date, count)
  return addCalendarMonths(date, count * INTERVAL_MONTHS[interval])
}

export function addDays(date: Date, days: number) {
  return new Date(date.getTime() + days * DAY_MS)
}

/**
 * Round H (H7): plan prices use the site-wide money format ("₹99", "₹999.50", "₹1,23,456"), the same as
 * Pricing. Kept as a named helper for the FAQ copy, which imports it.
 */
export function formatRupeesShort(amountMinor: number) {
  return formatMoney(amountMinor, 'INR')
}

/**
 * What one payment of `interval` saves compared with paying monthly for the same months;
 * null when it saves nothing (or for the monthly price itself).
 */
export function intervalSaving(monthlyMinor: number, amountMinor: number, interval: BillingInterval) {
  if (!isPublicBillingInterval(interval)) return null
  const months = INTERVAL_MONTHS[interval]
  if (months <= 1 || monthlyMinor <= 0) return null
  const monthlyTotalMinor = monthlyMinor * months
  const savingMinor = monthlyTotalMinor - amountMinor
  if (savingMinor <= 0) return null
  const monthsFree = Math.floor(savingMinor / monthlyMinor)
  return { savingMinor, monthlyTotalMinor, monthsFree, months }
}

/** What paying yearly saves compared with 12 monthly payments; null when it saves nothing. */
export function yearlySaving(monthlyMinor: number, yearlyMinor: number) {
  const saving = intervalSaving(monthlyMinor, yearlyMinor, 'year')
  return saving ? { savingMinor: saving.savingMinor, twelveMonthsMinor: saving.monthlyTotalMinor, monthsFree: saving.monthsFree } : null
}

/** When a free trial that starts at `start` ends: TRIAL_MONTHS calendar months later. */
export function trialEndsAt(start: Date, plan: PaidPlanCode) {
  return addInterval(start, 'month', TRIAL_MONTHS[plan])
}

/** Whole days left in a trial (rounded up), never below zero. */
export function trialDaysLeft(now: Date, endsAt: Date) {
  return Math.max(0, Math.ceil((endsAt.getTime() - now.getTime()) / DAY_MS))
}

/** Access end for an auto-renewing plan that is paid through `paidThrough`. */
export function autoRenewAccessUntil(paidThrough: Date) {
  return addDays(paidThrough, RENEWAL_GRACE_DAYS)
}

/** Access end after a failed renewal reported at `failedAt`. */
export function pastDueAccessUntil(paidThrough: Date | null, failedAt: Date) {
  const base = paidThrough && paidThrough.getTime() > failedAt.getTime() ? paidThrough : failedAt
  return addDays(base, RENEWAL_GRACE_DAYS)
}

/**
 * Access for a mandate that is approved but not charged yet: until the first scheduled
 * charge + grace (Cashfree schedules it T+1..T+4 after approval), never less than
 * FIRST_CHARGE_FALLBACK_DAYS and never more than FIRST_CHARGE_MAX_DAYS from now, so an
 * approved-but-never-charged mandate cannot give a free period.
 *
 * Owner (31 Dec): for a plain purchase whose first charge date was sent to Cashfree (plainPurchaseFirstChargeAt),
 * the ledger works this out from the FIRST approval, not from "now", so the waiting days are given once per mandate
 * (subscription-ledger.ts waitingAccessUntil). Mandates created before that fix keep this rule from "now".
 */
export const FIRST_CHARGE_MAX_DAYS = 8

/**
 * Owner (31 Dec): from this IST hour a mandate counts as created "after 9 PM" for Cashfree's first charge date rule.
 */
export const FIRST_CHARGE_LATE_HOUR_IST = 21
/** A small margin past the exact whole days ahead, so the date is never a few seconds short at Cashfree. Same IST day. */
const FIRST_CHARGE_MARGIN_MS = 15 * 60_000

/**
 * Owner (31 Dec): the first charge date sent to Cashfree for a plain purchase (no trial, no coupon, no current plan).
 * Before this fix none was sent, and Cashfree then scheduled the first charge one whole plan interval after approval
 * (a yearly plan approved on 1 Dec was first charged a year later), with only the ₹1 authorization taken.
 *
 * Cashfree's minimum, which this follows: card and UPI T+1, or T+2 when the mandate is created at or after 9 PM IST;
 * eNACH T+4. The payment method is not known when the mandate is created, so the earliest valid date (the card / UPI
 * one) is sent: Cashfree's docs say it keeps that date and sets next_schedule_date to the nearest possible debit date
 * of the method actually used (T+4 for eNACH). The time is the same clock time 1 or 2 whole days later (so the IST
 * date is exactly T+1 or T+2), plus FIRST_CHARGE_MARGIN_MS without ever moving past that IST day.
 */
export function plainPurchaseFirstChargeAt(at: Date) {
  const istHour = new Date(at.getTime() + IST_OFFSET_MS).getUTCHours()
  const days = istHour >= FIRST_CHARGE_LATE_HOUR_IST ? 2 : 1
  const target = at.getTime() + days * DAY_MS + FIRST_CHARGE_MARGIN_MS
  const lastMomentOfThatDay = istDayStart(at).getTime() + (days + 1) * DAY_MS - 1000
  return new Date(Math.min(target, lastMomentOfThatDay))
}

export function firstChargeAccessUntil(now: Date, firstChargeAt: Date | null) {
  const fallback = addDays(now, FIRST_CHARGE_FALLBACK_DAYS)
  const candidate = firstChargeAt ? addDays(firstChargeAt, RENEWAL_GRACE_DAYS) : fallback
  const earliest = candidate.getTime() < fallback.getTime() ? fallback : candidate
  const cap = addDays(now, FIRST_CHARGE_MAX_DAYS)
  return earliest.getTime() > cap.getTime() ? cap : earliest
}
