import type { CouponGate, CouponRedemptionInsert } from '../plan-coupon-repository'
import type { PlanCoupon } from '../plan-coupons'
import { subjectKey } from '../plans'
import type { CheckoutRecord } from '../subscription-types'

/**
 * In-memory CouponGate for tests, counting uses from the in-memory checkouts exactly as the SQL does: while the
 * checkout waits for the member (a day) or the bank (a week), and for good once it was activated.
 */
export function createMemoryCouponGate(checkouts: Map<string, CheckoutRecord>, clock: () => Date) {
  const coupons = new Map<string, PlanCoupon>()
  const redemptions: Array<CouponRedemptionInsert & { id: string }> = []
  const locked: string[] = []

  function counts(checkout: CheckoutRecord | undefined) {
    if (!checkout) return false
    if (checkout.activatedAt) return true
    const age = clock().getTime() - Date.parse(checkout.createdAt)
    if (checkout.status === 'created') return age < 24 * 3600_000
    if (checkout.status === 'pending_approval') return age < 7 * 24 * 3600_000
    return false
  }

  const gate: CouponGate = {
    async findByCode(code) { return coupons.get(code) ?? null },
    async lockByCode(_tx, code) { locked.push(code); return coupons.get(code) ?? null },
    async usage(_tx, couponId, subject) {
      const uses = redemptions.filter((row) => row.couponId === couponId && counts(checkouts.get(row.checkoutId)))
      return { total: uses.length, mine: uses.filter((row) => subjectKey(row.subject) === subjectKey(subject)).length }
    },
    async hadPaidPlan(_tx, subject, plan) {
      return [...checkouts.values()].some((row) => row.activatedAt && row.planCode === plan && subjectKey(row.subject) === subjectKey(subject))
    },
    async insertRedemption(_tx, input) {
      if (redemptions.some((row) => row.checkoutId === input.checkoutId)) throw new Error('unique_violation: one coupon per checkout')
      redemptions.push({ ...input, id: `r${redemptions.length + 1}` })
    },
    async couponIdForCheckout(checkoutId) {
      return redemptions.find((row) => row.checkoutId === checkoutId)?.couponId ?? null
    },
  }

  return {
    gate,
    coupons,
    redemptions,
    locked,
    add(overrides: Partial<PlanCoupon> & { code: string }): PlanCoupon {
      const coupon: PlanCoupon = {
        id: `c0000000-0000-4000-8000-${String(coupons.size + 1).padStart(12, '0')}`,
        note: null,
        planCodes: ['creator_pro', 'organization_pro'],
        intervals: ['month', 'half_year', 'year'],
        discountKind: 'free_months',
        percentOff: null,
        freeMonths: 3,
        periods: 1,
        newSubscribersOnly: false,
        usageLimit: null,
        perSubjectLimit: null,
        validFrom: null,
        validUntil: null,
        disabledAt: null,
        createdAt: clock().toISOString(),
        ...overrides,
      }
      coupons.set(coupon.code, coupon)
      return coupon
    },
  }
}
