import { DEFAULT_PUBLIC_SITE_URL } from '@/config/public-site'
import { formatMoney } from '@/features/payments/currency'
import { formatBillingDate } from './billing-view'
import { INTERVAL_LABELS, MANDATE_TRIAL_REMINDER_DAYS, pastTrialCancelBy, PLAN_LABELS, trialCancelBy, type BillingInterval, type PaidPlanCode } from './plans'
import { trialReminderDaysText } from './trial-copy'

/**
 * Auto-pay free trials (owner 10 Dec), PR 3: the words of the emails and in-app notices of a trial that runs on an
 * auto-pay mandate (plan_trials.terms 'mandate'). They follow the Terms the owner approved: the trial starts once
 * auto-pay is set up, the first payment is taken automatically on the date we show, we email 7 days and 3 days before
 * it (owner 13 Dec: MANDATE_TRIAL_REMINDER_DAYS), and turning off auto-renew by the cancel-by date (plans.ts
 * trialCancelBy, 2 days before the first payment) means nothing is charged and Pro stays on until that date.
 *
 * Pure: the billing job and its tests both use these. Dates are told in IST ("9 Feb 2027"), amounts in rupees.
 * Trials on the old terms ('no_payment') keep trials.ts trialReminderCopy, word for word.
 */

export type TrialEmail = { subject: string; text: string; html: string }

const DAY_MS = 24 * 60 * 60 * 1000

/** A trial of at least 28 days is "your free month" (the Terms' one month); an early-access test trial is "your free trial". */
export function trialIsMonthLong(startedAt: string | null | undefined, endsAt: string | null | undefined) {
  if (!startedAt || !endsAt) return true
  const days = (Date.parse(endsAt) - Date.parse(startedAt)) / DAY_MS
  return !Number.isFinite(days) || days >= 28
}

/** Where a member or an organization turns off auto-renew (the Terms' words). */
export function autoRenewSetting(planCode: PaidPlanCode) {
  return planCode === 'organization_pro' ? 'the organization’s Plan & billing' : 'Settings → Membership & billing'
}

function siteBillingUrl(siteUrl?: string) {
  const site = (siteUrl || process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_PUBLIC_SITE_URL).trim().replace(/\/+$/, '')
  return `${site}/settings/billing`
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

/** The same frame as the other billing emails (charge notice, "auto-pay is set up"). */
export function billingEmailHtml(input: { paragraphs: string[]; list?: string[]; billingUrl: string; why: string }) {
  const list = input.list?.length
    ? `<ol style="margin:0 0 16px;padding-left:22px;font-size:15px;line-height:1.6">
${input.list.map((line) => `<li style="margin:0 0 6px">${escapeHtml(line)}</li>`).join('\n')}
</ol>\n`
    : ''
  return `<!doctype html><html><body style="margin:0;background:#f7fafb;font-family:Arial,Helvetica,sans-serif;color:#102532">
<div style="max-width:600px;margin:0 auto;padding:24px">
<p style="font-weight:bold;color:#071b2d;font-size:18px;margin:0 0 20px">Sea N Shore</p>
<div style="background:#ffffff;border-radius:16px;padding:24px">
${input.paragraphs.map((paragraph) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6">${escapeHtml(paragraph)}</p>`).join('\n')}
${list}<p style="margin:0"><a href="${escapeHtml(input.billingUrl)}" style="display:inline-block;background:#075e82;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:bold">Open billing</a></p>
</div>
<div style="font-size:12px;color:#607481;padding:16px 4px;line-height:1.5">${escapeHtml(input.why)}</div>
</div></body></html>`
}

function trialReminderWhy(planCode: PaidPlanCode) {
  return planCode === 'organization_pro'
    ? 'You get this email because an organization you manage on Sea N Shore has a free trial with auto-pay.'
    : 'You get this email because your Sea N Shore account has a free trial with auto-pay.'
}

/** How the first payment is told: "₹99 will be taken automatically by auto-pay on 9 Feb 2027, and then every month until you cancel." */
function paymentSentence(input: { amountMinor: number; interval: BillingInterval; discounted: boolean; when: string }) {
  const amount = formatMoney(input.amountMinor, 'INR')
  const every = `every ${INTERVAL_LABELS[input.interval].noun}`
  return input.discounted
    ? `${amount}, your discounted price, will be taken automatically by auto-pay ${input.when}, and then a payment ${every} until you cancel. We email you before each payment.`
    : `${amount} will be taken automatically by auto-pay ${input.when}, and then ${every} until you cancel.`
}

export type MandateTrialReminderInput = {
  planCode: PaidPlanCode
  /** Which reminder: 7 days or 3 days before the first payment (MANDATE_TRIAL_REMINDER_DAYS). */
  days: 7 | 3
  /** When it is sent: past the cancel-by day (a late sweep), the email says turning auto-renew off may not stop it. */
  now: Date
  /** The trial's start and end (plan_trials), for "free month" against a shorter early-access test trial. */
  trialStartedAt?: string | null
  trialEndsAt?: string | null
  /** The mandate's first payment: its amount (already discounted for a 1–99% coupon), interval and date. */
  firstCharge: { amountMinor: number; interval: BillingInterval; on: string; discounted?: boolean; couponFreeTime?: boolean }
  siteUrl?: string
}

export type MandateTrialReminderCopy = TrialEmail & {
  /** The in-app notice (plan_trial_ending), shorter than the email; it opens the billing page. */
  notification: string
}

/** "by 7 Feb 2027": the cancel-by date (plans.ts trialCancelBy) of a first payment on `firstChargeOn`. */
export function trialCancelByDate(firstChargeOn: string) {
  const at = new Date(firstChargeOn)
  if (Number.isNaN(at.getTime())) return firstChargeOn
  const cancelBy = trialCancelBy(at).toISOString()
  return formatBillingDate(cancelBy) ?? cancelBy
}

/** Owner (13 Dec): said instead of the cancel-by sentence once the cancel-by day is over. */
export const TRIAL_LATE_CANCEL_SENTENCE = 'The first payment may already have been sent to your bank, so turning off auto-renew now may not stop it.'

/**
 * The 7-day and 3-day reminders of an auto-pay trial, before its first payment (owner 13 Dec). Without a coupon the
 * first payment is the trial end ("Your free month of Creator Pro ends on 9 Feb 2027"); with a free-time coupon after
 * the trial it is the coupon's end ("Your free time on Creator Pro ends on 9 Apr 2027"), and the cancel-by date counts
 * from that later payment. Sent after the cancel-by day (a late sweep), it says turning auto-renew off may not stop
 * the first payment instead of giving a date that is already over.
 */
export function mandateTrialReminderCopy(input: MandateTrialReminderInput): MandateTrialReminderCopy {
  const plan = PLAN_LABELS[input.planCode]
  const on = new Date(input.firstCharge.on)
  const date = formatBillingDate(input.firstCharge.on) ?? input.firstCharge.on
  const when = `on ${date}`
  const coupon = Boolean(input.firstCharge.couponFreeTime)
  const what = coupon
    ? `Your free time on ${plan}`
    : `Your ${trialIsMonthLong(input.trialStartedAt, input.trialEndsAt) ? 'free month' : 'free trial'} of ${plan}`
  const lead = `${what} ends ${when}.`
  const payment = paymentSentence({ ...input.firstCharge, discounted: Boolean(input.firstCharge.discounted), when })
  const late = !Number.isNaN(on.getTime()) && pastTrialCancelBy(input.now, on)
  const cancelBy = trialCancelByDate(input.firstCharge.on)
  const cancel = late
    ? TRIAL_LATE_CANCEL_SENTENCE
    : `To pay nothing, turn off auto-renew in ${autoRenewSetting(input.planCode)} by ${cancelBy}. Pro stays on until ${date}.`
  const body = `${lead} ${payment} ${cancel}`
  const billingUrl = siteBillingUrl(input.siteUrl)
  const why = trialReminderWhy(input.planCode)
  return {
    subject: `Your ${coupon ? 'free time' : 'free trial'} ends ${when}`,
    text: [body, billingUrl, why].join('\n\n'),
    html: billingEmailHtml({ paragraphs: [body], billingUrl, why }),
    notification: `${lead} ${formatMoney(input.firstCharge.amountMinor, 'INR')} will be taken automatically by auto-pay ${when}. ${late ? TRIAL_LATE_CANCEL_SENTENCE : `To pay nothing, turn off auto-renew by ${cancelBy}.`}`,
  }
}

export type TrialSetupInput = {
  planCode: PaidPlanCode
  interval: BillingInterval
  /** The full plan price (the mandate's limit). */
  amountMinor: number
  /** The first payment (already discounted for a 1–99% coupon) and its date. */
  firstChargeAmountMinor: number
  firstChargeOn: string
  /** A 1–99% coupon: the line about the limit shown by the UPI app, the card issuer or the bank. */
  discountLine?: string | null
  /** A free-time coupon runs on after the trial: the first payment is its end. */
  couponFreeTime?: boolean
  /** A bank account (eNACH) mandate: no ₹1 check. */
  bankAccount?: boolean
  /** "free month" or, for a shorter early-access test trial, "free trial". */
  monthLong?: boolean
}

/**
 * The "auto-pay is set up" lines of a trial checkout: the trial start, the first payment, the ₹1 check, how to pay
 * nothing (turn off auto-renew by the cancel-by date, counted from the first payment: a coupon's later one too) and the
 * two reminders.
 */
export function trialSetupLines(input: TrialSetupInput, authorizationLine: string): string[] {
  const date = formatBillingDate(input.firstChargeOn) ?? input.firstChargeOn
  const trial = input.monthLong === false ? 'free trial' : 'free month'
  const free = input.couponFreeTime
    ? `Free until ${date}: your ${trial}, then your coupon’s free time.`
    : `Free until ${date}.`
  const then = input.discountLine
    ? `Then ${formatMoney(input.firstChargeAmountMinor, 'INR')}, your discounted price, taken automatically by auto-pay on ${date}.`
    : `Then ${formatMoney(input.firstChargeAmountMinor, 'INR')} ${INTERVAL_LABELS[input.interval].per}, taken automatically by auto-pay on ${date}.`
  return [
    free,
    then,
    ...(input.discountLine ? [input.discountLine] : []),
    ...(input.bankAccount ? [] : [authorizationLine]),
    `To pay nothing, turn off auto-renew by ${trialCancelByDate(input.firstChargeOn)} in ${autoRenewSetting(input.planCode)}. Pro stays on until ${date}.`,
    `We’ll email you ${trialReminderDaysText(MANDATE_TRIAL_REMINDER_DAYS)} before the first payment.`,
  ]
}

/** The "auto-pay is set up" email of a trial checkout, worded as the start of the trial. */
export function trialSetupEmail(input: TrialSetupInput & { siteUrl?: string }, authorizationLine: string): TrialEmail {
  const plan = PLAN_LABELS[input.planCode]
  const which = INTERVAL_LABELS[input.interval].adjective.toLowerCase()
  const billingUrl = siteBillingUrl(input.siteUrl)
  const lead = `Your free trial of ${plan} has started, and auto-pay (${which}) is set up.`
  const lines = trialSetupLines(input, authorizationLine)
  const why = 'You get this email because you set up auto-pay for this plan on Sea N Shore.'
  return {
    subject: `Your free trial of ${plan} has started`,
    text: [lead, lines.map((line, index) => `${index + 1}. ${line}`).join('\n'), billingUrl, why].join('\n\n'),
    html: billingEmailHtml({ paragraphs: [lead], list: lines, billingUrl, why }),
  }
}
