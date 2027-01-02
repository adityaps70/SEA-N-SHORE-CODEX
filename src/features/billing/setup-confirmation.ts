import { DEFAULT_PUBLIC_SITE_URL } from '@/config/public-site'
import { formatMoney } from '@/features/payments/currency'
import type { ChargeNoticeEmail } from './charge-notice'
import { AUTHORIZATION_DONE_LINE, autoPaySetupLines, type FirstChargeNotice } from './checkout-messages'
import { hasStoredDiscount, type ChargePricing } from './plan-coupons'
import { INTERVAL_LABELS, PLAN_LABELS, type BillingInterval, type PaidPlanCode } from './plans'
import { trialIsMonthLong, trialSetupEmail, trialSetupLines, type TrialSetupInput } from './trial-emails'
import { trialFirstChargeOn } from './trials'

/**
 * Owner (7 Dec): the "auto-pay is set up" email, once per mandate, sent by the hourly billing job after Cashfree
 * reports the mandate approved (subscription_checkouts.setup_email_sent_at, migration 0119, records it). It carries the
 * same lines as "What you'll see when you set up auto-pay" on the billing page (checkout-messages.ts
 * autoPaySetupLines), told after the fact and for the method the member actually used, with the real date of the first
 * payment once it is known. Cashfree sends its own confirmation too.
 */

export type SetupConfirmationInput = {
  checkout: ChargePricing & {
    planCode: PaidPlanCode
    interval: BillingInterval
    startsAt: string | null
    nextChargeAt: string | null
    paymentMethod: string | null
    /** Auto-pay free trials (PR 3): a trial checkout's free-until date; the email is then worded as the trial start. */
    trialUntil?: string | null
    /** A free-time coupon's end (on a trial checkout it runs on after the trial). */
    couponFreeUntil?: string | null
    /** When the checkout started (a trial's free-until date was fixed then): "free month" against a test trial. */
    createdAt?: string | null
  }
  /** The first charge the billing job raised on a mandate it charges itself (Part B): when Cashfree takes it. */
  firstScheduledFor: string | null
  /** The first payment, when Cashfree already took it. */
  firstPaidAt: string | null
  /**
   * Owner (31 Dec): a plain purchase created with a first charge date (subscription-repository.ts listSetupEmailsDue):
   * Cashfree took the ₹1 check for it too. False / absent for every mandate created before the fix.
   */
  firstChargeSent?: boolean
  siteUrl?: string
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function formatDate(value: string | null, timeZone = 'Asia/Kolkata') {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone }).format(date)
}

/**
 * Auto-pay free trials (PR 3): a trial checkout whose first payment is still to come gets the trial-start wording
 * (trial-emails.ts); null for every other checkout, and for a trial whose first payment was already taken (today's
 * wording then tells it in the past).
 */
function trialSetup(input: SetupConfirmationInput): TrialSetupInput | null {
  const { checkout } = input
  if (!checkout.trialUntil || input.firstPaidAt) return null
  const merchant = checkout.chargeMode === 'merchant'
  const firstChargeOn = (merchant ? input.firstScheduledFor : null) ?? trialFirstChargeOn({ ...checkout, trialUntil: checkout.trialUntil })
  if (!firstChargeOn) return null
  const discounted = hasStoredDiscount(checkout)
  const bankAccount = ['enach', 'pnach'].includes(checkout.paymentMethod ?? '')
  const firstChargeAmountMinor = discounted ? checkout.couponAmountMinor : checkout.amountMinor
  // A 1–99% coupon: the limit line of "What you'll see" (the full price shows; we take the discounted price).
  const discountLine = discounted
    ? autoPaySetupLines({
      amountLabel: formatMoney(firstChargeAmountMinor, 'INR'), on: null, discounted: true, discountPayments: checkout.couponPayments,
      limitLabel: formatMoney(checkout.amountMinor, 'INR'), per: INTERVAL_LABELS[checkout.interval].per,
    }, false, { method: checkout.paymentMethod, after: true })[0]!
    : null
  return {
    planCode: checkout.planCode,
    interval: checkout.interval,
    amountMinor: checkout.amountMinor,
    firstChargeAmountMinor,
    firstChargeOn,
    discountLine,
    couponFreeTime: Boolean(checkout.couponFreeUntil && Date.parse(checkout.couponFreeUntil) > Date.parse(checkout.trialUntil)),
    bankAccount,
    monthLong: trialIsMonthLong(checkout.createdAt, checkout.trialUntil),
  }
}

/** The lines of the email (pure: the job and its tests both use it). */
export function setupConfirmationLines(input: SetupConfirmationInput): string[] {
  const trial = trialSetup(input)
  if (trial) return trialSetupLines(trial, AUTHORIZATION_DONE_LINE)
  const { checkout } = input
  const discounted = hasStoredDiscount(checkout)
  const merchant = checkout.chargeMode === 'merchant'
  const limit = { limitLabel: formatMoney(checkout.amountMinor, 'INR'), per: INTERVAL_LABELS[checkout.interval].per }
  const amountLabel = formatMoney(discounted ? checkout.couponAmountMinor : checkout.amountMinor, 'INR')
  // The ₹1 check: a first charge scheduled for later (a trial, a plan starting later), a coupon charged by Sea N Shore,
  // or (owner 31 Dec) a plain purchase sent with its first charge date.
  const authorization = merchant || Boolean(checkout.startsAt) || Boolean(input.firstChargeSent)
  const paidOn = formatDate(input.firstPaidAt)
  const notice: FirstChargeNotice = {
    amountLabel,
    // Cashfree's own date for the first charge it scheduled, or the date the billing job raised it for.
    on: formatDate(merchant ? input.firstScheduledFor : checkout.nextChargeAt ?? checkout.startsAt),
    ...(discounted ? { discounted: true, discountPayments: checkout.couponPayments } : {}),
    ...limit,
  }
  const lines = autoPaySetupLines(notice, authorization, { method: checkout.paymentMethod, after: true })
  // Already taken by the time the job runs: say so instead of a date that has passed.
  if (paidOn) lines[lines.length - 1] = `Your first ${authorization && !['enach', 'pnach'].includes(checkout.paymentMethod ?? '') ? 'real ' : ''}payment of ${amountLabel} was taken on ${paidOn}.`
  return lines
}

export function setupConfirmationEmail(input: SetupConfirmationInput): ChargeNoticeEmail {
  const trial = trialSetup(input)
  if (trial) return trialSetupEmail({ ...trial, siteUrl: input.siteUrl }, AUTHORIZATION_DONE_LINE)
  const plan = PLAN_LABELS[input.checkout.planCode]
  const which = INTERVAL_LABELS[input.checkout.interval].adjective.toLowerCase()
  const siteUrl = (input.siteUrl || process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_PUBLIC_SITE_URL).trim().replace(/\/+$/, '')
  const billingUrl = `${siteUrl}/settings/billing`
  const lead = `Your auto-pay for ${plan} (${which}) is set up. Here is what you’ll see:`
  const lines = setupConfirmationLines(input)
  const manage = 'You don’t need to do anything. To stop future payments, turn off auto-renew on your billing page.'
  const why = 'You get this email because you set up auto-pay for this plan on Sea N Shore.'
  return {
    subject: `${plan}: auto-pay is set up`,
    text: [lead, lines.map((line, index) => `${index + 1}. ${line}`).join('\n'), manage, billingUrl, why].join('\n\n'),
    html: `<!doctype html><html><body style="margin:0;background:#f7fafb;font-family:Arial,Helvetica,sans-serif;color:#102532">
<div style="max-width:600px;margin:0 auto;padding:24px">
<p style="font-weight:bold;color:#071b2d;font-size:18px;margin:0 0 20px">Sea N Shore</p>
<div style="background:#ffffff;border-radius:16px;padding:24px">
<p style="margin:0 0 12px;font-size:15px;line-height:1.6">${escapeHtml(lead)}</p>
<ol style="margin:0 0 16px;padding-left:22px;font-size:15px;line-height:1.6">
${lines.map((line) => `<li style="margin:0 0 6px">${escapeHtml(line)}</li>`).join('\n')}
</ol>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6">${escapeHtml(manage)}</p>
<p style="margin:0"><a href="${escapeHtml(billingUrl)}" style="display:inline-block;background:#075e82;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:bold">Open billing</a></p>
</div>
<div style="font-size:12px;color:#607481;padding:16px 4px;line-height:1.5">${escapeHtml(why)}</div>
</div></body></html>`,
  }
}
