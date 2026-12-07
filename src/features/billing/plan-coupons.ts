import { z } from 'zod'
import { formatMoney } from '@/features/payments/currency'
import type { PaymentCurrency } from '@/features/payments/types'
import { ALL_BILLING_INTERVALS, INTERVAL_LABELS, PAID_PLAN_CODES, PLAN_LABELS, addInterval, type BillingInterval, type PaidPlanCode } from './plans'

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
 * Part A charges coupons as free time: free months, or 100% off for N periods, move the first payment later by that
 * much and the member keeps the plan until then. The plan's price never changes, so the amount shown and charged
 * afterwards is the plan price.
 *
 * Part B (owner 1 Dec; not deployed until the Cashfree sandbox check passes): a smaller percentage (1–99%) for the
 * first N payments. Such a checkout is 'merchant': its discounted price (discountedAmountMinor) is stored once on the
 * checkout, and the app's billing job raises each charge, payments 1..N at that price and the plan price after
 * (chargeAmountForCycle). Every other checkout stays on Cashfree's own charging, unchanged.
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

/** Part A charges a coupon as free time only (free months, or 100% off). */
export function couponChargeableNow(coupon: Pick<PlanCoupon, 'discountKind' | 'percentOff'>) {
  return coupon.discountKind === 'free_months' || coupon.percentOff === 100
}

/** Part B: a smaller percentage (1–99%) off the first N payments, charged by the app ('merchant'). */
export function couponIsDiscount(coupon: Pick<PlanCoupon, 'discountKind' | 'percentOff'>) {
  return coupon.discountKind === 'percent' && coupon.percentOff !== null && Number.isInteger(coupon.percentOff)
    && coupon.percentOff >= 1 && coupon.percentOff <= 99
}

/** The smallest payment the app ever raises: ₹1, the floor of every discounted price. */
export const MIN_CHARGE_MINOR = 100

/**
 * Part B: THE price of one discounted payment, in paise. Owner (2 Dec): rounded DOWN to whole rupees,
 * floor(full × (100 − percent) / 100 / 100) × 100, never below ₹1 (20% off ₹999 = ₹799; 50% off ₹10 = ₹5). Owner (6 Dec):
 * a USD price is in cents, so the same rule rounds down to whole dollars, never below $1 (20% off $15.99 = $12). A result
 * that is not below the plan price gives no discount and is refused (couponDiscountIsEmpty). Computed once at checkout
 * and stored on it (subscription_checkouts.coupon_amount_minor); the price shown, the charge raised and the ledger's
 * amount check all read that stored figure.
 */
export function discountedAmountMinor(fullAmountMinor: number, percentOff: number) {
  if (!Number.isSafeInteger(fullAmountMinor) || fullAmountMinor < 0) throw new RangeError('amount_invalid')
  if (!Number.isInteger(percentOff) || percentOff < 1 || percentOff > 99) throw new RangeError('percent_invalid')
  return Math.max(MIN_CHARGE_MINOR, Math.floor((fullAmountMinor * (100 - percentOff)) / 10000) * 100)
}

/** What a mandate's charges are priced from: the plan price, plus the stored discount of a Part B checkout. */
export type ChargePricing = {
  amountMinor: number
  chargeMode?: 'auto' | 'merchant'
  couponAmountMinor?: number | null
  couponPayments?: number | null
}

type StoredDiscount = ChargePricing & { chargeMode: 'merchant'; couponAmountMinor: number; couponPayments: number }

/** True for a checkout charged by the app with a Part B discount (payments 1..N discounted). */
export function hasStoredDiscount(checkout: ChargePricing): checkout is StoredDiscount {
  return checkout.chargeMode === 'merchant' && typeof checkout.couponAmountMinor === 'number' && typeof checkout.couponPayments === 'number'
    && checkout.couponPayments >= 1
}

/**
 * The amount of payment number `cycle` (1 = the first payment) of a mandate: the stored discounted price for payments
 * 1..N of a Part B checkout, otherwise (and from payment N+1) the plan price. An 'auto' checkout is always the plan
 * price, exactly as before Part B.
 */
export function chargeAmountForCycle(checkout: ChargePricing, cycle: number) {
  if (!Number.isInteger(cycle) || cycle < 1) throw new RangeError('cycle_invalid')
  return hasStoredDiscount(checkout) && cycle <= checkout.couponPayments ? checkout.couponAmountMinor : checkout.amountMinor
}

/** Part B: discounted payments still to come after `paidCycles` successful payments (0 when none, or no discount). */
export function discountedPaymentsLeft(checkout: ChargePricing, paidCycles: number) {
  return hasStoredDiscount(checkout) ? Math.max(0, checkout.couponPayments - Math.max(0, paidCycles)) : 0
}

/** "a month", "every 6 months", "a year": how often the plan price is paid, for the price lines. */
export const INTERVAL_EVERY: Record<BillingInterval, string> = { month: 'a month', half_year: 'every 6 months', year: 'a year', day: 'a day' }

/** "2 of 3 discounted payments left" while a Part B discount runs; null once it is over (or without one). */
export function discountProgressLine(checkout: ChargePricing, paidCycles: number) {
  if (!hasStoredDiscount(checkout)) return null
  const left = discountedPaymentsLeft(checkout, paidCycles)
  if (left <= 0) return null
  return `${left} of ${checkout.couponPayments} discounted payment${checkout.couponPayments === 1 ? '' : 's'} left`
}

/** How long a coupon's free time lasts for a plan billed every `interval`, as calendar months. */
export function couponFreeMonths(coupon: Pick<PlanCoupon, 'discountKind' | 'freeMonths' | 'percentOff' | 'periods'>, interval: BillingInterval) {
  if (coupon.discountKind === 'free_months') return coupon.freeMonths ?? 0
  // The admin-only daily test interval: 100% off is counted in days (couponTerms), not months.
  if (interval === 'day') return 0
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
  /** The first payment is taken on this date; the member has the plan until then. (Part B: no free time, so the base.) */
  freeUntil: Date
  /** The plan price charged from then on (unchanged by the coupon). */
  amountMinor: number
  /** Part B only: the discounted price of each of the first `payments` payments (the figure stored at checkout). */
  discount?: { percentOff: number; amountMinor: number; payments: number }
}

/**
 * The one calculation the price shown and the price charged both use: the coupon's free time starts where the plan's
 * first payment would have been (`base`: the end of a free trial or of the current period, or now). Part B: no free
 * time; the first N payments from `base` on (so after a free trial) are at the discounted price.
 */
export function couponTerms(coupon: PlanCoupon, input: { interval: BillingInterval; base: Date; amountMinor: number }): CouponTerms {
  const months = couponFreeMonths(coupon, input.interval)
  // 100% off N payments of the admin-only daily test price: N free days.
  const freeUntil = input.interval === 'day' && coupon.discountKind === 'percent' && coupon.percentOff === 100
    ? addInterval(input.base, 'day', coupon.periods)
    : addInterval(input.base, 'month', months)
  return {
    code: coupon.code,
    label: couponLabel(coupon, input.interval),
    freeUntil,
    amountMinor: input.amountMinor,
    ...(couponIsDiscount(coupon)
      ? { discount: { percentOff: coupon.percentOff!, amountMinor: discountedAmountMinor(input.amountMinor, coupon.percentOff!), payments: coupon.periods } }
      : {}),
  }
}

/** Part B: a discount that is no discount at this price (the ₹1 floor reaches the plan price); never used. */
export function couponDiscountIsEmpty(terms: CouponTerms) {
  return Boolean(terms.discount && terms.discount.amountMinor >= terms.amountMinor)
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

/** Checks that need no database: switched on, dates, plan and interval, and whether it can be charged (Part A or B). */
export function couponRefusalAt(coupon: PlanCoupon, input: { plan: PaidPlanCode; interval: BillingInterval; now: Date }): CouponRefusal | null {
  if (coupon.disabledAt) return 'disabled'
  if (coupon.validFrom && Date.parse(coupon.validFrom) > input.now.getTime()) return 'not_started'
  if (coupon.validUntil && Date.parse(coupon.validUntil) <= input.now.getTime()) return 'expired'
  if (!coupon.planCodes.includes(input.plan)) return 'wrong_plan'
  if (!coupon.intervals.includes(input.interval)) return 'wrong_interval'
  if (!couponChargeableNow(coupon) && !couponIsDiscount(coupon)) return 'not_available_yet'
  return null
}

const optionalCount = (label: string, max: number) => z.number().int(`Enter a whole number for ${label}.`).min(1, `${label[0]!.toUpperCase()}${label.slice(1)} is at least 1.`).max(max, `${label[0]!.toUpperCase()}${label.slice(1)} is at most ${max.toLocaleString('en-IN')}.`).nullable()

/** A coupon as an administrator creates it. */
export const planCouponInputSchema = z.object({
  code: z.string().trim().transform(normalisePlanCouponCode)
    .pipe(z.string().regex(PLAN_COUPON_CODE_PATTERN, 'Use 3–32 letters, numbers, hyphens or underscores for the code, for example WELCOME3.')),
  note: z.string().trim().max(200, 'Keep the note under 200 characters.').transform((value) => value || null).nullable(),
  planCodes: z.array(z.enum(PAID_PLAN_CODES)).min(1, 'Choose at least one plan.').transform((values) => [...new Set(values)]),
  intervals: z.array(z.enum(ALL_BILLING_INTERVALS)).min(1, 'Choose at least one payment interval.').transform((values) => [...new Set(values)]),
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
    // Part B: 1–99% off the first N payments (charged by the app), or 100% (free time, Part A). The bounds are
    // checked above, so every whole percentage from 1 to 100 is accepted.
    if (input.percentOff === null) context.addIssue({ code: 'custom', path: ['percentOff'], message: 'Enter the percentage off (100 makes it free).' })
    if (input.freeMonths !== null) context.addIssue({ code: 'custom', path: ['freeMonths'], message: 'A percentage coupon has no free months.' })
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

/**
 * "Free until 1 Mar 2027, then ₹999 per year" for the member, before checkout. Part B: "20% off: ₹799 for your first
 * 3 yearly payments, then ₹999 a year" ("…your first yearly payment…" for one; "…from 1 Mar 2027…" after a trial).
 */
export function couponPriceLine(terms: CouponTerms, interval: BillingInterval, formatDate: (iso: string) => string | null, options: { startsOn?: string | null; currency?: PaymentCurrency } = {}) {
  const currency = options.currency ?? 'INR'
  if (terms.discount) {
    const which = INTERVAL_LABELS[interval].adjective.toLowerCase()
    const payments = terms.discount.payments === 1 ? `your first ${which} payment` : `your first ${terms.discount.payments} ${which} payments`
    const from = options.startsOn ? ` from ${options.startsOn}` : ''
    return `${terms.discount.percentOff}% off: ${formatMoney(terms.discount.amountMinor, currency)} for ${payments}${from}, then ${formatMoney(terms.amountMinor, currency)} ${INTERVAL_EVERY[interval]}.`
  }
  return `${terms.label}: free until ${formatDate(terms.freeUntil.toISOString()) ?? 'the free time ends'}, then ${formatMoney(terms.amountMinor, currency)} ${INTERVAL_LABELS[interval].per}.`
}

/**
 * Admin › Coupons uses log: what one use gives. Part A: "free until 1 Mar 2027". Part B: "20% off: ₹799 for 3 payments ·
 * 2 of 3 discounted payments left" (or "· all 3 discounted payments taken").
 */
export function couponUseTermsLine(
  use: { freeUntil: string; discount: { percentOff: number | null; amountMinor: number; payments: number; paid: number; left: number } | null; currency?: PaymentCurrency },
  formatDate: (iso: string) => string,
) {
  if (!use.discount) return `free until ${formatDate(use.freeUntil)}`
  const { percentOff, amountMinor, payments, left } = use.discount
  const price = `${percentOff !== null ? `${percentOff}% off: ` : ''}${formatMoney(amountMinor, use.currency ?? 'INR')} for ${payments} payment${payments === 1 ? '' : 's'}`
  const status = left > 0
    ? `${left} of ${payments} discounted payment${payments === 1 ? '' : 's'} left`
    : `all ${payments} discounted payment${payments === 1 ? '' : 's'} taken`
  return `${price} · ${status}`
}

export function couponPlanLabels(coupon: Pick<PlanCoupon, 'planCodes'>) {
  return coupon.planCodes.map((plan) => PLAN_LABELS[plan]).join(' and ')
}
