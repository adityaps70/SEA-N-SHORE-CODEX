import { MANDATE_TRIAL_REMINDER_DAYS, MANDATE_TRIALS_FROM, PLAN_LABELS, TRIAL_CANCEL_NOTICE_DAYS, TRIAL_MONTHS, type PaidPlanCode } from './plans'

/**
 * Auto-pay free trials (owner, 10 Dec), PR 4: every public and member-facing sentence that describes the free trial
 * offer itself, in one place. Pure, safe to import from client components.
 *
 * Until MANDATE_TRIALS_FROM (1 Jan 2027 00:00 IST) the offer is the no-payment trial (TRIAL_MONTHS months, no payment
 * details) and these say so; from that moment they describe the one-month auto-pay trial. Every function takes `now`
 * (default: the current time), and the pages that show them render on every request, so the switch happens at
 * midnight without a deploy. The old sentences live only here, behind trialsAreAutoPay (trial-copy-contract.test.ts).
 */

/** "2 days", "1 day". */
export function daysInWords(days: number) {
  return `${days} day${days === 1 ? '' : 's'}`
}

/**
 * "7 days and 3 days" from MANDATE_TRIAL_REMINDER_DAYS (owner 13 Dec): when the auto-pay trial's reminders go out,
 * before its first payment. The no-payment trial's own sentence (faqFreeTrialAnswer before the switch) keeps "7 days and
 * 1 day" (TRIAL_REMINDER_DAYS): those trials keep their terms.
 */
export function trialReminderDaysText(days: readonly number[] = MANDATE_TRIAL_REMINDER_DAYS) {
  const words = days.map(daysInWords)
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

/** "at least 2 days before" (TRIAL_CANCEL_NOTICE_DAYS). */
export const TRIAL_CANCEL_NOTICE_TEXT = `at least ${daysInWords(TRIAL_CANCEL_NOTICE_DAYS)} before`

/** True from 1 Jan 2027 00:00 IST: the free trial on offer is the one-month auto-pay trial. */
export function trialsAreAutoPay(now: Date = new Date()) {
  return now.getTime() >= MANDATE_TRIALS_FROM.getTime()
}

/** The plan card pill: "3 months free" / "2 months free" before the switch, "1 month free" from it. */
export function trialBadge(plan: PaidPlanCode, now: Date = new Date()) {
  return trialsAreAutoPay(now) ? '1 month free' : `${TRIAL_MONTHS[plan]} months free`
}

/** The small print under a paid plan's price on /pricing, /plans and the landing page. */
export function planCardTrialNote(now: Date = new Date()) {
  return trialsAreAutoPay(now)
    ? `Start with a 1-month free trial. Auto-pay is set up at checkout; turn it off ${TRIAL_CANCEL_NOTICE_TEXT} the trial ends and you pay nothing.`
    : 'Start with a free trial, no payment details needed.'
}

/**
 * The one-line offer where the subject's own offer is not known (the Organization Pro chooser, which lists several
 * organizations): the no-payment trial before the switch, the auto-pay trial from it.
 */
export function publicTrialOfferLabel(plan: PaidPlanCode, now: Date = new Date()) {
  return trialsAreAutoPay(now) ? mandateTrialOfferLabel(plan, null) : noPaymentTrialOfferLabel(plan)
}

/** The old offer (only while a subject is offered the no-payment trial, i.e. before the switch). */
export function noPaymentTrialOfferLabel(plan: PaidPlanCode) {
  return `Try ${PLAN_LABELS[plan]} free for ${TRIAL_MONTHS[plan]} months. No payment details needed.`
}

/** The old offer's box on the billing page (only while the subject is offered the no-payment trial). */
export function noPaymentTrialOfferCopy(plan: PaidPlanCode) {
  return {
    title: `Try ${PLAN_LABELS[plan]} free for ${TRIAL_MONTHS[plan]} months`,
    text: `No payment details needed and nothing is charged during the trial. You can choose a paid plan at any time; the first payment is taken on the day the trial ends. One free trial per ${plan === 'organization_pro' ? 'organization' : 'member'}.`,
  }
}

/** "1-month" or, for an early-access test trial, "7-day". */
export function mandateTrialLength(testDays: number | null) {
  return testDays ? `${testDays}-day` : '1-month'
}

/** The auto-pay trial's button: "Start your 1-month free trial" (a test trial: "Start your 7-day free trial"). */
export function mandateTrialButtonLabel(testDays: number | null) {
  return `Start your ${mandateTrialLength(testDays)} free trial`
}

/** "Try Creator Pro free for 1 month" (a test trial: "… for 7 days"). */
export function mandateTrialOfferTitle(plan: PaidPlanCode, testDays: number | null) {
  return `Try ${PLAN_LABELS[plan]} free for ${testDays ? `${testDays} days` : '1 month'}`
}

/** The auto-pay trial offer in one line. */
export function mandateTrialOfferLabel(plan: PaidPlanCode, testDays: number | null) {
  return `${mandateTrialOfferTitle(plan, testDays)}. Auto-pay is set up at checkout; turn it off ${TRIAL_CANCEL_NOTICE_TEXT} the trial ends and you pay nothing.`
}

/**
 * Before approval, above the three-amounts box: "Free until 9 Feb 2027. Then ₹99 per month, taken automatically. Turn
 * off auto-renew by 7 Feb 2027 and you pay nothing." `freeUntil` is the day the first payment is taken (the end of the
 * trial, or of a coupon's free time added after it), `price` what is taken then ("₹99 per month"), `cancelBy` the last
 * day turning auto-renew off still stops it (plans.ts trialCancelBy).
 */
export function mandateTrialCheckoutLine(input: { freeUntil: string; price: string; cancelBy: string }) {
  return `Free until ${input.freeUntil}. Then ${input.price}, taken automatically. Turn off auto-renew by ${input.cancelBy} and you pay nothing.`
}

/** The billing panel while an auto-pay trial runs with auto-renew on. */
export function runningMandateTrialLines(input: { trialEndsOn: string; price: string; firstChargeOn: string; cancelBy: string }) {
  return [
    `Free trial until ${input.trialEndsOn}. Then ${input.price}, taken automatically on ${input.firstChargeOn}.`,
    `To pay nothing, turn off auto-renew by ${input.cancelBy}.`,
  ]
}

/**
 * Auto-renew turned off during an auto-pay trial. `lateCancel`: after the cancel-by day, when the first payment was
 * already sent to the member's bank and may still be taken. `firstChargeOn` is also the last day of Pro.
 */
export function cancelledMandateTrialLine(input: { firstChargeOn: string; lateCancel: boolean }) {
  return input.lateCancel
    ? `Auto-renew is off. The first payment on ${input.firstChargeOn} may still be taken, because it was already sent to your bank. Pro stays on until ${input.firstChargeOn}.`
    : `Auto-renew is off. You won’t be charged. Pro stays on until ${input.firstChargeOn}.`
}

/** Shown instead of a trial button when the trial is not offered outside India (organizations: their part only). */
export function outsideIndiaTrialNote(plan: PaidPlanCode) {
  return plan === 'organization_pro'
    ? 'Free trials are open to organizations based in India.'
    : 'Free trials are open to members who live in India or hold Indian nationality, and to organizations based in India.'
}

/** FAQ "What do the paid plans cost?": what is free at the start of each plan. */
export function faqPlanTrialClause(plan: PaidPlanCode, now: Date = new Date()) {
  return trialsAreAutoPay(now) ? 'the first month is free' : `the first ${TRIAL_MONTHS[plan]} months are free`
}

/** FAQ "Why register my organization?": the organization's free trial. */
export function faqOrganizationTrialClause(now: Date = new Date()) {
  return trialsAreAutoPay(now)
    ? 'every organization can start with a one-month free trial, with auto-pay set up at checkout'
    : `every organization gets the first ${TRIAL_MONTHS.organization_pro} months free with no payment details needed`
}

/** FAQ "How does the free trial work?" (Help and the landing page). */
export function faqFreeTrialAnswer(now: Date = new Date()) {
  if (trialsAreAutoPay(now)) {
    return `Creator Pro and Organization Pro each come with a one-month free trial, once per member and once per organization. Start it in Settings → Membership & billing (or an organization’s Plan & billing) by setting up auto-pay at checkout with UPI AutoPay, a card or a bank account; setting it up may include a refundable ₹1 check. Before you approve, you see the date the trial ends and the price you will pay after it. If you do not cancel, the first payment is taken automatically on that date, and we email you ${trialReminderDaysText()} before. To cancel, turn off auto-renew in the same place ${TRIAL_CANCEL_NOTICE_TEXT} the trial end date: you are not charged, and Pro stays on until that date.`
  }
  return `Start the free trial from Settings → Membership & billing (or an organization’s Plan & billing) with no payment details: Creator Pro is free for ${TRIAL_MONTHS.creator_pro} months and Organization Pro for ${TRIAL_MONTHS.organization_pro} months, once per member or organization. You can choose a paid plan at any time during the trial and the first payment is only taken on the day the trial ends. We remind you 7 days and 1 day before. If you do nothing, the account returns to the free plan; anything you published with Pro is kept but hidden until you subscribe.`
}
