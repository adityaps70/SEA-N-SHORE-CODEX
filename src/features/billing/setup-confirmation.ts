import { DEFAULT_PUBLIC_SITE_URL } from '@/config/public-site'
import { facts, note, paragraph, renderEmailFrame, type FactRow } from '@/features/email-design/frame'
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

type PlainSetup = {
  lines: string[]
  amountLabel: string
  limitLabel: string
  per: string
  /** The first payment's date, while it is still to come. */
  on: string | null
  /** When the first payment was already taken. */
  paidOn: string | null
  /** Cashfree took the ₹1 check (the first line is then AUTHORIZATION_DONE_LINE). */
  check: boolean
}

/** A checkout without a trial still to come: the lines, and the facts the email's table shows. */
function plainSetup(input: SetupConfirmationInput): PlainSetup {
  const { checkout } = input
  const discounted = hasStoredDiscount(checkout)
  const merchant = checkout.chargeMode === 'merchant'
  const limit = { limitLabel: formatMoney(checkout.amountMinor, 'INR'), per: INTERVAL_LABELS[checkout.interval].per }
  const amountLabel = formatMoney(discounted ? checkout.couponAmountMinor : checkout.amountMinor, 'INR')
  // The ₹1 check: a first charge scheduled for later (a trial, a plan starting later), a coupon charged by Sea N Shore,
  // or (owner 31 Dec) a plain purchase sent with its first charge date.
  const authorization = merchant || Boolean(checkout.startsAt) || Boolean(input.firstChargeSent)
  const bank = ['enach', 'pnach'].includes(checkout.paymentMethod ?? '')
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
  if (paidOn) lines[lines.length - 1] = `Your first ${authorization && !bank ? 'real ' : ''}payment of ${amountLabel} was taken on ${paidOn}.`
  return { lines, amountLabel, ...limit, on: notice.on, paidOn, check: authorization && !bank }
}

/** The lines of the email (pure: the job and its tests both use it). */
export function setupConfirmationLines(input: SetupConfirmationInput): string[] {
  const trial = trialSetup(input)
  if (trial) return trialSetupLines(trial, AUTHORIZATION_DONE_LINE)
  return plainSetup(input).lines
}

export function setupConfirmationEmail(input: SetupConfirmationInput): ChargeNoticeEmail {
  const trial = trialSetup(input)
  if (trial) return trialSetupEmail({ ...trial, siteUrl: input.siteUrl }, AUTHORIZATION_DONE_LINE)
  const plan = PLAN_LABELS[input.checkout.planCode]
  const which = INTERVAL_LABELS[input.checkout.interval].adjective.toLowerCase()
  const siteUrl = (input.siteUrl || process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_PUBLIC_SITE_URL).trim().replace(/\/+$/, '')
  const billingUrl = `${siteUrl}/settings/billing`
  const lead = `Your auto-pay for ${plan} (${which}) is set up. Here is what you’ll see:`
  const setup = plainSetup(input)
  const { lines } = setup
  const manage = 'You don’t need to do anything. To stop future payments, turn off auto-renew on your billing page.'
  const why = 'You get this email because you set up auto-pay for this plan on Sea N Shore.'
  // The approved design: the plan, the first payment and its date in a table; the ₹1 check and the limit in a note.
  const firstLine = lines[lines.length - 1]!
  const rows: FactRow[] = [
    ['Plan', `${plan}, ${which}`],
    ['First payment', setup.amountLabel, true],
    ...(setup.paidOn ? [['Taken on', setup.paidOn] as FactRow] : setup.on ? [['Payment date', setup.on] as FactRow] : []),
    ['Most that can be taken', `${setup.limitLabel} ${setup.per}`],
  ]
  const noteLines = lines.slice(0, -1)
  const preheader = setup.paidOn || setup.on ? (setup.paidOn ? firstLine : `Your first payment of ${setup.amountLabel} is on ${setup.on}.`) : firstLine
  const body = facts(rows)
    + (setup.paidOn || setup.on ? '' : paragraph(firstLine, { size: 15 }))
    + (noteLines.length ? note(noteLines.join(' '), 'ocean', setup.check ? 'About the ₹1 and the limit' : 'About the limit') : '')
    + paragraph(manage, { size: 15 })
  return {
    subject: `${plan}: auto-pay is set up`,
    text: [lead, lines.map((line, index) => `${index + 1}. ${line}`).join('\n'), manage, billingUrl, why].join('\n\n'),
    html: renderEmailFrame({
      siteUrl,
      area: 'Billing',
      preheader,
      tag: ['Auto-pay is on', 'green'],
      title: `Your auto-pay for ${plan} is set up`,
      body,
      cta: ['Open billing', billingUrl],
      why,
    }),
  }
}
