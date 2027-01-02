import { DEFAULT_PUBLIC_SITE_URL } from '@/config/public-site'
import { facts, paragraph, renderEmailFrame, type FactRow } from '@/features/email-design/frame'
import { formatMoney } from '@/features/payments/currency'
import { createResendEmailClient, loadResendApiKey, type ResendEmailClient } from '@/lib/email/resend'
import { emailSuppressions, isReservedRecipient } from '@/lib/email/suppression'
import { chargeAmountForCycle, discountedPaymentsLeft, hasStoredDiscount, INTERVAL_EVERY, type ChargePricing } from './plan-coupons'
import { addInterval, INTERVAL_LABELS, PLAN_LABELS, type BillingInterval, type PaidPlanCode } from './plans'

/**
 * Plan coupons, Part B (owner 1 Dec): before each charge the app raises on a 'merchant' mandate (a 1–99% coupon), the
 * member (or the organization's owner and administrators) gets our own advance-notice email, in addition to
 * Cashfree's / NPCI's pre-debit notice: the plan, the amount, the date, and how many discounted payments are left
 * (or that this is the last one, and the full price from the next payment on). The one automatic retry of a failed
 * payment gets its own notice, saying it is the second attempt.
 *
 * Sent by the hourly billing job (subscription-service.ts runSweep) once per charge: the payment row's
 * notice_sent_at (migration 0115) is set after the send, and Resend's idempotency key per charge and recipient stops a
 * double send if the job stops in between. A do-not-email or reserved address is skipped. Logs carry ids and counts,
 * never an address or a name.
 */

export const CHARGE_NOTICE_FROM = 'Sea N Shore <billing@mail.seanshore.in>'

export type ChargeNoticeEmail = { subject: string; text: string; html: string }

/** Sends one notice; false when the address is on the do-not-email list (nothing was sent). */
export type ChargeNoticeMailer = (input: ChargeNoticeEmail & { to: string; idempotencyKey: string; category?: 'billing_charge_notice' | 'billing_setup_email' | 'billing_trial_reminder' }) => Promise<boolean>

function formatDate(date: Date, timeZone = 'Asia/Kolkata') {
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone }).format(date)
}

export type ChargeNoticeInput = {
  checkout: ChargePricing & { planCode: PaidPlanCode; interval: BillingInterval; paidThroughAt: string | null }
  /** Payment number of this charge (1 = the first payment). */
  cycle: number
  /** When Cashfree takes it. */
  scheduledFor: Date
  /** Owner (2 Dec): the one automatic retry of this payment after it failed (the second and last attempt). */
  retry?: boolean
  siteUrl?: string
}

/** The copy of one advance notice. Pure: the job and its tests both use it. */
export function chargeNoticeEmail(input: ChargeNoticeInput): ChargeNoticeEmail & { discountedPaymentsLeftAfter: number | null } {
  const { checkout, cycle } = input
  const plan = PLAN_LABELS[checkout.planCode]
  const which = INTERVAL_LABELS[checkout.interval].adjective.toLowerCase()
  const amount = formatMoney(chargeAmountForCycle(checkout, cycle), 'INR')
  const full = formatMoney(checkout.amountMinor, 'INR')
  const on = formatDate(input.scheduledFor)
  const siteUrl = (input.siteUrl || process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_PUBLIC_SITE_URL).trim().replace(/\/+$/, '')
  const billingUrl = `${siteUrl}/settings/billing`

  const discounted = hasStoredDiscount(checkout) && cycle <= checkout.couponPayments
  const leftAfter = discounted ? discountedPaymentsLeft(checkout, cycle) : null
  // The period this payment pays for starts at the later of its date and the paid-through date; the next payment
  // (the first at the full price after the last discounted one) is one interval later.
  const paidThrough = checkout.paidThroughAt ? new Date(checkout.paidThroughAt) : null
  const periodStart = paidThrough && paidThrough.getTime() > input.scheduledFor.getTime() ? paidThrough : input.scheduledFor
  const nextPaymentOn = formatDate(addInterval(periodStart, checkout.interval))

  const lead = input.retry
    ? `Your last payment for ${plan} didn’t go through, so we’ll try once more: we’ll take ${amount} for ${plan} (${which}) on ${on} through your auto-pay mandate. This is the second and last automatic attempt for this payment.`
    : `We’ll take ${amount} for ${plan} (${which}) on ${on} through your auto-pay mandate.`
  const discountLine = !discounted
    ? null
    : leftAfter && leftAfter > 0
      ? `This is discounted payment ${cycle} of ${checkout.couponPayments}. ${leftAfter} of ${checkout.couponPayments} discounted payment${checkout.couponPayments === 1 ? '' : 's'} left after this one.`
      : `This is your last discounted payment; from ${nextPaymentOn} ${full} ${INTERVAL_EVERY[checkout.interval]}.`
  const manage = 'You don’t need to do anything. To stop future payments, turn off auto-renew on your billing page before the payment date.'
  const why = 'You get this email because you set up auto-pay for this plan on Sea N Shore.'
  const paragraphs = [lead, ...(discountLine ? [discountLine] : []), manage]
  // The approved design: the plan, the amount, the date and the discount in a table.
  const rows: FactRow[] = [
    ['Plan', `${plan}, ${which}`],
    ['Amount', amount, true],
    ['Payment date', on],
    ...(!discounted ? [] : leftAfter && leftAfter > 0
      ? [['Discounted payment', `${cycle} of ${checkout.couponPayments} (${leftAfter} left after this one)`] as FactRow]
      : [['Discounted payment', `${cycle} of ${checkout.couponPayments}, your last one`] as FactRow, [`From ${nextPaymentOn}`, `${full} ${INTERVAL_EVERY[checkout.interval]}`] as FactRow]),
  ]

  return {
    subject: input.retry ? `${plan}: second attempt, ${amount} will be charged on ${on}` : `${plan}: ${amount} will be charged on ${on}`,
    text: [...paragraphs, billingUrl, why].join('\n\n'),
    html: renderEmailFrame({
      siteUrl,
      area: 'Billing',
      preheader: input.retry ? 'This is the second and last automatic attempt for this payment.' : 'You don’t need to do anything.',
      tag: input.retry ? ['Second attempt', 'amber'] : ['Upcoming payment', 'ocean'],
      title: `${amount} will be charged on ${on}`,
      body: (input.retry ? paragraph(lead, { size: 15 }) : '') + facts(rows) + paragraph(manage, { size: 15 }),
      cta: ['Open billing', billingUrl],
      why,
    }),
    discountedPaymentsLeftAfter: leftAfter,
  }
}

/**
 * The app's email path (Resend) for the notices, created on first use. Null when no Resend key is available (the
 * job then leaves the notice unsent and tries again on its next run). Every address is checked against the
 * do-not-email list and the reserved test domains first.
 */
export function createChargeNoticeMailer(deps: {
  loadApiKey?: () => Promise<string | null>
  isSuppressed?: (email: string) => Promise<boolean>
  client?: Pick<ResendEmailClient, 'sendEmail'>
} = {}): () => Promise<ChargeNoticeMailer | null> {
  let resolved: Promise<ChargeNoticeMailer | null> | null = null
  const isSuppressed = deps.isSuppressed ?? ((email: string) => emailSuppressions.isSuppressed(email))
  return () => {
    resolved ??= (async () => {
      const client = deps.client ?? await (async () => {
        const key = await (deps.loadApiKey ?? (() => loadResendApiKey()))()
        return key ? createResendEmailClient({ apiKey: key }) : null
      })()
      if (!client) {
        // Retried on the next run, once a key can be loaded.
        resolved = null
        return null
      }
      return async (input) => {
        if (isReservedRecipient(input.to) || await isSuppressed(input.to)) return false
        await client.sendEmail({
          from: CHARGE_NOTICE_FROM,
          to: input.to,
          subject: input.subject,
          text: input.text,
          html: input.html,
          idempotencyKey: input.idempotencyKey,
          tags: [{ name: 'category', value: input.category ?? 'billing_charge_notice' }],
        })
        return true
      }
    })()
    return resolved
  }
}
