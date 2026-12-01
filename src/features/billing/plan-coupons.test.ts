import { describe, expect, it } from 'vitest'
import { couponChargeableNow, couponLabel, couponRefusalAt, couponTerms, normalisePlanCouponCode, planCouponInputSchema, type PlanCoupon } from './plan-coupons'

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

  it('refuses a coupon that is off, outside its dates, for another plan or interval, or a smaller percentage (Part B)', () => {
    const at = (coupon: Partial<PlanCoupon>, interval: 'month' | 'year' = 'month', plan: 'creator_pro' | 'organization_pro' = 'creator_pro') =>
      couponRefusalAt({ ...base, ...coupon }, { plan, interval, now: NOW })
    expect(at({})).toBeNull()
    expect(at({ disabledAt: '2026-11-30T00:00:00.000Z' })).toBe('disabled')
    expect(at({ validFrom: '2026-12-02T00:00:00.000Z' })).toBe('not_started')
    expect(at({ validUntil: '2026-12-01T06:00:00.000Z' })).toBe('expired')
    expect(at({ planCodes: ['organization_pro'] })).toBe('wrong_plan')
    expect(at({ intervals: ['year'] })).toBe('wrong_interval')
    expect(at({ discountKind: 'percent', percentOff: 20, freeMonths: null })).toBe('not_available_yet')
    expect(couponChargeableNow({ discountKind: 'percent', percentOff: 100 })).toBe(true)
  })

  it('normalises codes and validates the admin form, allowing only free time in Part A', () => {
    expect(normalisePlanCouponCode(' welcome 3 ')).toBe('WELCOME3')
    expect(planCouponInputSchema.parse(form)).toMatchObject({ code: 'WELCOME3', note: null, freeMonths: 3 })
    const issues = (input: Record<string, unknown>) => {
      const result = planCouponInputSchema.safeParse({ ...form, ...input })
      return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'))
    }
    expect(issues({ code: 'x' })).toEqual(['code'])
    expect(issues({ planCodes: [] })).toEqual(['planCodes'])
    expect(issues({ intervals: [] })).toEqual(['intervals'])
    expect(issues({ discountKind: 'percent', percentOff: 20, freeMonths: null })).toEqual(['percentOff'])
    expect(issues({ discountKind: 'percent', percentOff: 100, freeMonths: null, periods: 3 })).toEqual([])
    expect(issues({ freeMonths: null })).toEqual(['freeMonths'])
    expect(issues({ freeMonths: 25 })).toEqual(['freeMonths'])
    expect(issues({ periods: 2 })).toEqual(['periods'])
    expect(issues({ validFrom: '2027-01-02T00:00:00+05:30', validUntil: '2027-01-01T23:59:59+05:30' })).toEqual(['validUntil'])
  })
})
