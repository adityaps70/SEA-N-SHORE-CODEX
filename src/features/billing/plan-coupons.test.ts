import { describe, expect, it } from 'vitest'
import {
  chargeAmountForCycle,
  couponChargeableNow,
  couponDiscountIsEmpty,
  couponIsDiscount,
  couponLabel,
  couponPriceLine,
  couponRefusalAt,
  couponTerms,
  couponUseTermsLine,
  discountedAmountMinor,
  discountedPaymentsLeft,
  discountProgressLine,
  hasStoredDiscount,
  MIN_CHARGE_MINOR,
  normalisePlanCouponCode,
  planCouponInputSchema,
  type PlanCoupon,
} from './plan-coupons'

const base: PlanCoupon = {
  id: 'c1', code: 'WELCOME3', note: null, planCodes: ['creator_pro', 'organization_pro'], intervals: ['month', 'half_year', 'year'],
  discountKind: 'free_months', percentOff: null, freeMonths: 3, periods: 1, newSubscribersOnly: false, usageLimit: null,
  perSubjectLimit: null, validFrom: null, validUntil: null, disabledAt: null, createdAt: '2026-11-30T00:00:00.000Z',
}
const NOW = new Date('2026-12-01T06:00:00.000Z')

const form = {
  code: 'welcome3', note: '', planCodes: ['creator_pro'], intervals: ['month'], discountKind: 'free_months', percentOff: null, freeMonths: 3,
  periods: 1, newSubscribersOnly: false, usageLimit: null, perSubjectLimit: 1, validFrom: null, validUntil: null,
}

describe('plan coupons (owner 30 Nov)', () => {
  it('turns free months or 100% off for N periods into free time from the first payment date', () => {
    expect(couponTerms(base, { interval: 'month', base: NOW, amountMinor: 9900 })).toEqual({
      code: 'WELCOME3', label: '3 extra months free', freeUntil: new Date('2027-03-01T06:00:00.000Z'), amountMinor: 9900,
    })
    const twoYearlyFree = { ...base, discountKind: 'percent' as const, percentOff: 100, freeMonths: null, periods: 2 }
    expect(couponTerms(twoYearlyFree, { interval: 'year', base: new Date('2027-01-31T06:00:00.000Z'), amountMinor: 99900 })).toMatchObject({
      label: 'First 2 yearly payments free', freeUntil: new Date('2029-01-31T06:00:00.000Z'), amountMinor: 99900,
    })
    expect(couponTerms({ ...twoYearlyFree, periods: 1 }, { interval: 'half_year', base: NOW, amountMinor: 1000000 }).freeUntil).toEqual(new Date('2027-06-01T06:00:00.000Z'))
  })

  it('labels each kind of discount', () => {
    expect(couponLabel({ ...base, freeMonths: 1 })).toBe('1 extra month free')
    expect(couponLabel({ ...base, discountKind: 'percent', percentOff: 100, freeMonths: null, periods: 1 }, 'month')).toBe('First monthly payment free')
    expect(couponLabel({ ...base, discountKind: 'percent', percentOff: 20, freeMonths: null, periods: 3 }, 'year')).toBe('20% off the first 3 yearly payments')
  })

  it('refuses a coupon that is off, outside its dates, for another plan or interval, or a percentage it cannot charge', () => {
    const at = (coupon: Partial<PlanCoupon>, interval: 'month' | 'year' = 'month', plan: 'creator_pro' | 'organization_pro' = 'creator_pro') =>
      couponRefusalAt({ ...base, ...coupon }, { plan, interval, now: NOW })
    expect(at({})).toBeNull()
    expect(at({ disabledAt: '2026-11-30T00:00:00.000Z' })).toBe('disabled')
    expect(at({ validFrom: '2026-12-02T00:00:00.000Z' })).toBe('not_started')
    expect(at({ validUntil: '2026-12-01T06:00:00.000Z' })).toBe('expired')
    expect(at({ planCodes: ['organization_pro'] })).toBe('wrong_plan')
    expect(at({ intervals: ['year'] })).toBe('wrong_interval')
    // Part B (owner 1 Dec): 1–99% off is now charged by the app; a percentage outside 1–100 never is.
    expect(at({ discountKind: 'percent', percentOff: 20, freeMonths: null })).toBeNull()
    expect(at({ discountKind: 'percent', percentOff: 1, freeMonths: null })).toBeNull()
    expect(at({ discountKind: 'percent', percentOff: 99, freeMonths: null })).toBeNull()
    expect(at({ discountKind: 'percent', percentOff: 0, freeMonths: null })).toBe('not_available_yet')
    expect(at({ discountKind: 'percent', percentOff: null, freeMonths: null })).toBe('not_available_yet')
    expect(couponChargeableNow({ discountKind: 'percent', percentOff: 100 })).toBe(true)
  })

  it('normalises codes and validates the admin form: free time, or 1–100% off for N payments', () => {
    expect(normalisePlanCouponCode(' welcome 3 ')).toBe('WELCOME3')
    expect(planCouponInputSchema.parse(form)).toMatchObject({ code: 'WELCOME3', note: null, freeMonths: 3 })
    const issues = (input: Record<string, unknown>) => {
      const result = planCouponInputSchema.safeParse({ ...form, ...input })
      return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'))
    }
    expect(issues({ code: 'x' })).toEqual(['code'])
    expect(issues({ planCodes: [] })).toEqual(['planCodes'])
    expect(issues({ intervals: [] })).toEqual(['intervals'])
    // Part B: 1–99% for 1–36 payments is accepted; 0, over 100, a fraction or no percentage is refused on the field.
    expect(issues({ discountKind: 'percent', percentOff: 20, freeMonths: null })).toEqual([])
    expect(issues({ discountKind: 'percent', percentOff: 1, freeMonths: null, periods: 36 })).toEqual([])
    expect(issues({ discountKind: 'percent', percentOff: 99, freeMonths: null, periods: 3 })).toEqual([])
    expect(issues({ discountKind: 'percent', percentOff: 0, freeMonths: null })).toEqual(['percentOff'])
    expect(issues({ discountKind: 'percent', percentOff: 101, freeMonths: null })).toEqual(['percentOff'])
    expect(issues({ discountKind: 'percent', percentOff: 12.5, freeMonths: null })).toEqual(['percentOff'])
    expect(issues({ discountKind: 'percent', percentOff: null, freeMonths: null })).toEqual(['percentOff'])
    expect(issues({ discountKind: 'percent', percentOff: 20, freeMonths: null, periods: 37 })).toEqual(['periods'])
    expect(issues({ discountKind: 'percent', percentOff: 20, freeMonths: 3 })).toEqual(['freeMonths'])
    expect(issues({ discountKind: 'percent', percentOff: 100, freeMonths: null, periods: 3 })).toEqual([])
    expect(issues({ freeMonths: null })).toEqual(['freeMonths'])
    expect(issues({ freeMonths: 25 })).toEqual(['freeMonths'])
    expect(issues({ periods: 2 })).toEqual(['periods'])
    expect(issues({ validFrom: '2027-01-02T00:00:00+05:30', validUntil: '2027-01-01T23:59:59+05:30' })).toEqual(['validUntil'])
  })
})

describe('plan coupons, Part B: a percentage off the first payments (owner 1 Dec)', () => {
  const twenty: PlanCoupon = { ...base, code: 'TWENTY', discountKind: 'percent', percentOff: 20, freeMonths: null, periods: 3 }

  it('works out the discounted price once, rounded DOWN to whole rupees (owner 2 Dec), never below ₹1', () => {
    expect(discountedAmountMinor(99900, 20)).toBe(79900) // ₹799 → ₹799
    expect(discountedAmountMinor(1000, 50)).toBe(500) // ₹10, 50% off → ₹5
    expect(discountedAmountMinor(9900, 1)).toBe(9800) // ₹98.01 → ₹98
    expect(discountedAmountMinor(9900, 99)).toBe(100) // 99 paise → the ₹1 floor
    expect(discountedAmountMinor(1499900, 33)).toBe(1004900) // ₹10,049.33 → ₹10,049
    expect(discountedAmountMinor(10050, 25)).toBe(7500) // ₹75.375 → ₹75
    expect(discountedAmountMinor(100000, 20)).toBe(80000) // whole already
    expect(discountedAmountMinor(150, 50)).toBe(100) // 75 paise → the ₹1 floor
    for (const [full, percent] of [[99900, 20], [9900, 1], [1499900, 33], [10050, 25], [1999, 7]] as const) {
      expect(discountedAmountMinor(full, percent) % 100).toBe(0)
    }
    expect(MIN_CHARGE_MINOR).toBe(100)
    for (const percent of [0, 100, 12.5, -1]) expect(() => discountedAmountMinor(9900, percent)).toThrow('percent_invalid')
    expect(() => discountedAmountMinor(-1, 20)).toThrow('amount_invalid')
    expect(couponIsDiscount(twenty)).toBe(true)
    expect(couponIsDiscount({ discountKind: 'percent', percentOff: 100 })).toBe(false)
    expect(couponIsDiscount({ discountKind: 'free_months', percentOff: null })).toBe(false)
  })

  it('gives the discount as terms with no free time, and refuses an empty discount', () => {
    const terms = couponTerms(twenty, { interval: 'year', base: NOW, amountMinor: 99900 })
    expect(terms).toEqual({ code: 'TWENTY', label: '20% off the first 3 yearly payments', freeUntil: NOW, amountMinor: 99900, discount: { percentOff: 20, amountMinor: 79900, payments: 3 } })
    expect(couponDiscountIsEmpty(terms)).toBe(false)
    expect(couponDiscountIsEmpty(couponTerms({ ...twenty, percentOff: 99 }, { interval: 'month', base: NOW, amountMinor: 100 }))).toBe(true)
    // Free time (Part A) has no discount part.
    expect(couponTerms(base, { interval: 'month', base: NOW, amountMinor: 9900 })).not.toHaveProperty('discount')
  })

  it('prices each payment: 1..N discounted, N+1 on at the plan price; an auto checkout is always the plan price', () => {
    const merchant = { amountMinor: 99900, chargeMode: 'merchant' as const, couponAmountMinor: 79900, couponPayments: 3 }
    expect([1, 2, 3, 4, 5, 40].map((cycle) => chargeAmountForCycle(merchant, cycle))).toEqual([79900, 79900, 79900, 99900, 99900, 99900])
    expect([0, 1, 2, 3, 4].map((paid) => discountedPaymentsLeft(merchant, paid))).toEqual([3, 2, 1, 0, 0])
    expect(discountProgressLine(merchant, 1)).toBe('2 of 3 discounted payments left')
    expect(discountProgressLine({ ...merchant, couponPayments: 1 }, 0)).toBe('1 of 1 discounted payment left')
    expect(discountProgressLine(merchant, 3)).toBeNull()
    // 'auto' (or no charge mode at all, as before Part B): always the plan price, even if discount figures were present.
    for (const auto of [{ amountMinor: 99900 }, { amountMinor: 99900, chargeMode: 'auto' as const, couponAmountMinor: 79900, couponPayments: 3 }]) {
      expect([1, 2, 3, 4].map((cycle) => chargeAmountForCycle(auto, cycle))).toEqual([99900, 99900, 99900, 99900])
      expect(discountedPaymentsLeft(auto, 0)).toBe(0)
      expect(hasStoredDiscount(auto)).toBe(false)
      expect(discountProgressLine(auto, 0)).toBeNull()
    }
    expect(() => chargeAmountForCycle(merchant, 0)).toThrow('cycle_invalid')
  })

  it('shows the member the price line, singular and plural, and from when after a trial', () => {
    const format = () => '1 Mar 2027'
    const yearlyTerms = couponTerms({ ...twenty, percentOff: 20 }, { interval: 'year', base: NOW, amountMinor: 99900 })
    expect(couponPriceLine(yearlyTerms, 'year', format)).toBe('20% off: ₹799 for your first 3 yearly payments, then ₹999 a year.')
    const whole = couponTerms(twenty, { interval: 'year', base: NOW, amountMinor: 100000 })
    expect(couponPriceLine(whole, 'year', format)).toBe('20% off: ₹800 for your first 3 yearly payments, then ₹1,000 a year.')
    const one = couponTerms({ ...twenty, periods: 1 }, { interval: 'month', base: NOW, amountMinor: 9900 })
    expect(couponPriceLine(one, 'month', format)).toBe('20% off: ₹79 for your first monthly payment, then ₹99 a month.')
    expect(couponPriceLine(whole, 'year', format, { startsOn: '1 Mar 2027' })).toBe('20% off: ₹800 for your first 3 yearly payments from 1 Mar 2027, then ₹1,000 a year.')
    const half = couponTerms({ ...twenty, periods: 2 }, { interval: 'half_year', base: NOW, amountMinor: 1000000 })
    expect(couponPriceLine(half, 'half_year', format)).toBe('20% off: ₹8,000 for your first 2 half-yearly payments, then ₹10,000 every 6 months.')
    // Part A's line is unchanged.
    expect(couponPriceLine(couponTerms(base, { interval: 'month', base: NOW, amountMinor: 9900 }), 'month', format)).toBe('3 extra months free: free until 1 Mar 2027, then ₹99 per month.')
  })

  it('tells the administrator what each use gives and how many discounted payments are left', () => {
    const format = (iso: string) => iso.slice(0, 10)
    expect(couponUseTermsLine({ freeUntil: '2027-03-01T06:00:00.000Z', discount: null }, format)).toBe('free until 2027-03-01')
    expect(couponUseTermsLine({ freeUntil: '2026-12-01T06:00:00.000Z', discount: { percentOff: 20, amountMinor: 79900, payments: 3, paid: 1, left: 2 } }, format))
      .toBe('20% off: ₹799 for 3 payments · 2 of 3 discounted payments left')
    expect(couponUseTermsLine({ freeUntil: '2026-12-01T06:00:00.000Z', discount: { percentOff: 50, amountMinor: 4950, payments: 1, paid: 1, left: 0 } }, format))
      .toBe('50% off: ₹49.50 for 1 payment · all 1 discounted payment taken')
  })
})

describe('partial-discount coupons on a USD price (owner, 6 Dec)', () => {
  it('rounds down to whole dollars, never below $1', () => {
    expect(discountedAmountMinor(1599, 20)).toBe(1200) // 20% off $15.99 = $12.79 → $12
    expect(discountedAmountMinor(1500, 50)).toBe(700) // 50% off $15 = $7.50 → $7
    expect(discountedAmountMinor(150, 90)).toBe(100) // never below $1
  })

  it('shows dollars on the price line and on the admin coupon-use line', () => {
    const terms = { amountMinor: 1500, discount: { percentOff: 20, amountMinor: 1200, payments: 3 } }
    const line = couponPriceLine(terms as never, 'month', () => null, { currency: 'USD' })
    expect(line).toContain('$12')
    expect(line).toContain('$15')
    expect(line).not.toContain('₹')
    const use = couponUseTermsLine({ freeUntil: '2026-12-06T00:00:00.000Z', discount: { percentOff: 20, amountMinor: 1200, payments: 3, paid: 1, left: 2 }, currency: 'USD' } as never, () => '')
    expect(use).toContain('$12')
    expect(use).not.toContain('₹')
  })
})
