import { z } from 'zod'
import { formatMoney } from '@/features/payments/currency'
import { BILLING_INTERVALS, INTERVAL_LABELS, PAID_PLAN_CODES, PLAN_LABELS, addInterval, type BillingInterval, type PaidPlanCode } from './plans'

/**
 * Plan coupons (owner, 30 Nov). Created in Admin › Billing › Coupons; a member enters one before the auto-pay
 * checkout. Owner's rules:
 * - for Creator Pro, Organization Pro or both, and chosen intervals (monthly, 6 months, yearly);
 * - a percentage off (1–100%, 100% = free) for N billing periods, or free extra months;
 * - total uses and uses per member or organization; start and end dates; on/off;
 * - a "new subscribers only" tickbox per coupon; otherwise new and returning subscribers may use it;
 * - after a free trial the coupon covers the first paid periods after the trial;
 * - one coupon per subscription.
 *
 * Part A (this release) charges coupons as free time: free months, or 100% off for N periods, move the first payment
 * later by that much and the member keeps the plan until then. The plan's price never changes, so the amount shown
 * and charged afterwards is the plan price. A smaller percentage (Part B) needs the app to raise each charge itself;
 * until then such a coupon can be saved but not used.
 */

export const PLAN_COUPON_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{2,31}$/
export const MAX_FREE_MONTHS = 24
export const MAX_COUPON_PERIODS = 36

export type PlanCoupon = {
  id: string
  code: string
  note: string | null
  planCodes: PaidPlanCode[]
  intervals: BillingInterval[]
  discountKind: 'percent' | 'free_months'
  percentOff: number | null
  freeMonths: number | null
  periods: number
  newSubscribersOnly: boolean
  usageLimit: number | null
  perSubjectLimit: number | null
  validFrom: string | null
  validUntil: string | null
  disabledAt: string | null
  createdAt: string
}

export function normalisePlanCouponCode(value: string) {
  return value.trim().toUpperCase().replace(/\s+/g, '')
}

/** Part A charges a coupon as free time only (free months, or 100% off). Smaller percentages arrive in Part B. */
export function couponChargeableNow(coupon: Pick<PlanCoupon, 'discountKind' | 'percentOff'>) {
  return coupon.discountKind === 'free_months' || coupon.percentOff === 100
}

/** How long a coupon's free time lasts for a plan billed every `interval`, as calendar months. */
export function couponFreeMonths(coupon: Pick<PlanCoupon, 'discountKind' | 'freeMonths' | 'percentOff' | 'periods'>, interval: BillingInterval) {
  if (coupon.discountKind === 'free_months') return coupon.freeMonths ?? 0
  if (coupon.percentOff === 100) return coupon.periods * (interval === 'month' ? 1 : interval === 'half_year' ? 6 : 12)
  return 0
}

/** "3 months free", "First 2 yearly payments free", "20% off the first 3 payments". */
export function couponLabel(coupon: Pick<PlanCoupon, 'discountKind' | 'freeMonths' | 'percentOff' | 'periods'>, interval?: BillingInterval) {
  if (coupon.discountKind === 'free_months') {
    const months = coupon.freeMonths ?? 0
    return `${months} extra month${months === 1 ? '' : 's'} free`
  }
  const which = interval ? `${INTERVAL_LABELS[interval].adjective.toLowerCase()} ` : ''
  if (coupon.percentOff === 100) {
    return coupon.periods === 1 ? `First ${which}payment free` : `First ${coupon.periods} ${which}payments free`
  }
  return coupon.periods === 1 ? `${coupon.percentOff}% off the first ${which}payment` : `${coupon.percentOff}% off the first ${coupon.periods} ${which}payments`
}

export type CouponTerms = {
  code: string
  label: string
  /** The first payment is taken on this date; the member has the plan until then. */
  freeUntil: Date
  /** The plan price charged from then on (unchanged by the coupon). */
  amountMinor: number
}

/**
 * The one calculation the price shown and the price charged both use: the coupon's free time starts where the plan's
 * first payment would have been (`base`: the end of a free trial or of the current period, or now).
 */
export function couponTerms(coupon: PlanCoupon, input: { interval: BillingInterval; base: Date; amountMinor: number }): CouponTerms {
  const months = couponFreeMonths(coupon, input.interval)
  return {
    code: coupon.code,
    label: couponLabel(coupon, input.interval),
    freeUntil: addInterval(input.base, 'month', months),
    amountMinor: input.amountMinor,
  }
}

export type CouponRefusal =
  | 'not_found' | 'disabled' | 'not_started' | 'expired' | 'wrong_plan' | 'wrong_interval'
  | 'used_up' | 'already_used' | 'new_subscribers_only' | 'not_with_plan_change' | 'not_available_yet'

export function couponRefusalMessage(refusal: CouponRefusal, context: { planLabel?: string; interval?: BillingInterval } = {}) {
  switch (refusal) {
    case 'not_found': return 'We couldn’t find that code. Check the spelling and try again.'
    case 'disabled': return 'This code is switched off.'
    case 'not_started': return 'This code isn’t valid yet.'
    case 'expired': return 'This code has expired.'
    case 'wrong_plan': return `This code isn’t for ${context.planLabel ?? 'this plan'}.`
    case 'wrong_interval': return `This code isn’t for ${context.interval ? INTERVAL_LABELS[context.interval].adjective.toLowerCase() : 'this'} billing. Choose another payment interval.`
    case 'used_up': return 'This code has been fully used.'
    case 'already_used': return 'You’ve already used this code the most times allowed.'
    case 'new_subscribers_only': return 'This code is for new subscribers only.'
    case 'not_with_plan_change': return 'A code can’t be used while auto-renew is on. Use it when you next start a plan.'
    case 'not_available_yet': return 'This code can’t be used yet. Please try again later.'
  }
}

/** Checks that need no database: switched on, dates, plan and interval, and whether Part A can charge it. */
export function couponRefusalAt(coupon: PlanCoupon, input: { plan: PaidPlanCode; interval: BillingInterval; now: Date }): CouponRefusal | null {
  if (coupon.disabledAt) return 'disabled'
  if (coupon.validFrom && Date.parse(coupon.validFrom) > input.now.getTime()) return 'not_started'
  if (coupon.validUntil && Date.parse(coupon.validUntil) <= input.now.getTime()) return 'expired'
  if (!coupon.planCodes.includes(input.plan)) return 'wrong_plan'
  if (!coupon.intervals.includes(input.interval)) return 'wrong_interval'
  if (!couponChargeableNow(coupon)) return 'not_available_yet'
  return null
}

const optionalCount = (label: string, max: number) => z.number().int(`Enter a whole number for ${label}.`).min(1, `${label[0]!.toUpperCase()}${label.slice(1)} is at least 1.`).max(max, `${label[0]!.toUpperCase()}${label.slice(1)} is at most ${max.toLocaleString('en-IN')}.`).nullable()

/** A coupon as an administrator creates it. */
export const planCouponInputSchema = z.object({
  code: z.string().trim().transform(normalisePlanCouponCode)
    .pipe(z.string().regex(PLAN_COUPON_CODE_PATTERN, 'Use 3–32 letters, numbers, hyphens or underscores for the code, for example WELCOME3.')),
  note: z.string().trim().max(200, 'Keep the note under 200 characters.').transform((value) => value || null).nullable(),
  planCodes: z.array(z.enum(PAID_PLAN_CODES)).min(1, 'Choose at least one plan.').transform((values) => [...new Set(values)]),
  intervals: z.array(z.enum(BILLING_INTERVALS)).min(1, 'Choose at least one payment interval.').transform((values) => [...new Set(values)]),
  discountKind: z.enum(['percent', 'free_months'], 'Choose a percentage off or free extra months.'),
  percentOff: z.number().int('Enter a whole percentage.').min(1, 'The percentage is at least 1.').max(100, 'The percentage is at most 100.').nullable(),
  freeMonths: z.number().int('Enter a whole number of months.').min(1, 'Give at least 1 free month.').max(MAX_FREE_MONTHS, `Give at most ${MAX_FREE_MONTHS} free months.`).nullable(),
  periods: z.number().int('Enter a whole number of payments.').min(1, 'The discount lasts at least 1 payment.').max(MAX_COUPON_PERIODS, `The discount lasts at most ${MAX_COUPON_PERIODS} payments.`),
  newSubscribersOnly: z.boolean(),
  usageLimit: optionalCount('the total uses', 1_000_000),
  perSubjectLimit: optionalCount('the uses per member or organization', 1000),
  validFrom: z.string().datetime({ offset: true, message: 'Enter a valid start date.' }).nullable(),
  validUntil: z.string().datetime({ offset: true, message: 'Enter a valid end date.' }).nullable(),
}).superRefine((input, context) => {
  if (input.discountKind === 'percent') {
    if (input.percentOff === null) context.addIssue({ code: 'custom', path: ['percentOff'], message: 'Enter the percentage off (100 makes it free).' })
    if (input.freeMonths !== null) context.addIssue({ code: 'custom', path: ['freeMonths'], message: 'A percentage coupon has no free months.' })
    if (input.percentOff !== null && input.percentOff < 100) {
      context.addIssue({ code: 'custom', path: ['percentOff'], message: 'Percentages below 100% arrive in the next update. For now use 100% (free) or free extra months.' })
    }
  } else {
    if (input.freeMonths === null) context.addIssue({ code: 'custom', path: ['freeMonths'], message: 'Enter how many months are free.' })
    if (input.percentOff !== null) context.addIssue({ code: 'custom', path: ['percentOff'], message: 'A free-months coupon has no percentage.' })
    if (input.periods !== 1) context.addIssue({ code: 'custom', path: ['periods'], message: 'Free months are given once; leave the number of payments at 1.' })
  }
  if (input.validFrom && input.validUntil && Date.parse(input.validUntil) <= Date.parse(input.validFrom)) {
    context.addIssue({ code: 'custom', path: ['validUntil'], message: 'The end date must be after the start date.' })
  }
})

export type PlanCouponInput = z.infer<typeof planCouponInputSchema>

/** "Free until 1 Mar 2027, then ₹999 per year" for the member, before checkout. */
export function couponPriceLine(terms: CouponTerms, interval: BillingInterval, formatDate: (iso: string) => string | null) {
  return `${terms.label}: free until ${formatDate(terms.freeUntil.toISOString()) ?? 'the free time ends'}, then ${formatMoney(terms.amountMinor, 'INR')} ${INTERVAL_LABELS[interval].per}.`
}

export function couponPlanLabels(coupon: Pick<PlanCoupon, 'planCodes'>) {
  return coupon.planCodes.map((plan) => PLAN_LABELS[plan]).join(' and ')
}
