import { describe, expect, it, vi } from 'vitest'

vi.mock('@/features/admin/mfa-gate', () => ({ canUsePlatformAdminAuthority: vi.fn(async () => false) }))
vi.mock('./subscription-repository', () => ({ subscriptionRepository: { listActivePrices: vi.fn() } }))
vi.mock('./subscription-service', () => ({ subscriptionService: { isConfigured: vi.fn() } }))

import { createCashfreeSubscriptionsClient } from './cashfree-subscriptions'
import { buildPlanBillingView } from './billing-view'
import { chargeNoticeEmail } from './charge-notice'
import { summarizePlanPrices } from './components/plan-cards'
import { loadPlanBillingView } from './page-data'
import { createCachedActivePrices } from './plan-price-cache'
import { couponTerms, planCouponInputSchema, type PlanCoupon } from './plan-coupons'
import {
  addInterval,
  ALL_BILLING_INTERVALS,
  BILLING_INTERVALS,
  INTERVAL_LABELS,
  intervalSaving,
  isBillingInterval,
  isPublicBillingInterval,
  TEST_BILLING_INTERVAL,
} from './plans'
import { loadPublicPlanPrices } from './public-prices'
import type { SubscriptionRepository } from './subscription-repository'
import { testPrice } from './testing/memory-billing-store'

/**
 * Owner (2 Dec): admin-only test prices and the daily interval they alone may use, for a supervised live test of Plan
 * coupons Part B. Every switch over intervals handles 'day' (or refuses it), and a test price never reaches members.
 */
const member = [testPrice(), testPrice({ id: 'y', interval: 'year', amountMinor: 100000 })]
const test = testPrice({ id: 't', interval: 'day', amountMinor: 1000, adminOnly: true })
const subject = { kind: 'profile' as const, profileId: '33333333-3333-4333-8333-333333333333' }
const NOW = new Date('2026-12-02T06:00:00.000Z')

describe('the daily test interval', () => {
  it('is a stored interval but never a public one', () => {
    expect(BILLING_INTERVALS).toEqual(['month', 'half_year', 'year'])
    expect(ALL_BILLING_INTERVALS).toEqual(['month', 'half_year', 'year', 'day'])
    expect(TEST_BILLING_INTERVAL).toBe('day')
    expect(isBillingInterval('day')).toBe(true)
    expect(isPublicBillingInterval('day')).toBe(false)
    expect(isBillingInterval('week')).toBe(false)
    expect(INTERVAL_LABELS.day).toEqual({ adjective: 'Daily', per: 'per day', noun: 'day' })
  })

  it('adds whole days, compares with nothing, and maps to a daily Cashfree plan', async () => {
    expect(addInterval(new Date('2027-01-31T06:00:00.000Z'), 'day')).toEqual(new Date('2027-02-01T06:00:00.000Z'))
    expect(addInterval(new Date('2027-01-31T06:00:00.000Z'), 'day', 3)).toEqual(new Date('2027-02-03T06:00:00.000Z'))
    expect(addInterval(new Date('2027-01-31T06:00:00.000Z'), 'month')).toEqual(new Date('2027-02-28T06:00:00.000Z'))
    expect(intervalSaving(9900, 1000, 'day')).toBeNull()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ plan_id: 'snsp_t' }), { status: 200 }))
    await createCashfreeSubscriptionsClient({ clientId: 'x', clientSecret: 'y', environment: 'sandbox', international: false }, fetchMock)
      .createPlan({ planId: 'snsp_t', name: 'Creator Pro daily', amountMinor: 1000, interval: 'day' })
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body))
    expect(body).toMatchObject({ plan_type: 'PERIODIC', plan_recurring_amount: 10, plan_intervals: 1, plan_interval_type: 'DAY' })
  })

  it('lets a coupon name it, counts 100% off in days, and prices 50% off a ₹10 test price at ₹5', () => {
    const form = {
      code: 'half2', note: null, planCodes: ['creator_pro'], intervals: ['day'], discountKind: 'percent', percentOff: 50, freeMonths: null,
      periods: 2, newSubscribersOnly: false, usageLimit: 1, perSubjectLimit: 1, validFrom: null, validUntil: null,
    }
    expect(planCouponInputSchema.parse(form)).toMatchObject({ code: 'HALF2', intervals: ['day'] })
    expect(planCouponInputSchema.safeParse({ ...form, intervals: ['week'] }).success).toBe(false)
    const coupon = { ...planCouponInputSchema.parse(form), id: 'c', disabledAt: null, createdAt: NOW.toISOString() } as PlanCoupon
    expect(couponTerms(coupon, { interval: 'day', base: NOW, amountMinor: 1000 })).toMatchObject({ freeUntil: NOW, discount: { percentOff: 50, amountMinor: 500, payments: 2 } })
    expect(couponTerms({ ...coupon, percentOff: 100 }, { interval: 'day', base: NOW, amountMinor: 1000 }).freeUntil).toEqual(new Date('2026-12-04T06:00:00.000Z'))
    expect(couponTerms({ ...coupon, discountKind: 'free_months', percentOff: null, freeMonths: 1, periods: 1 }, { interval: 'day', base: NOW, amountMinor: 1000 }).freeUntil)
      .toEqual(new Date('2027-01-02T06:00:00.000Z'))
  })

  it('gives the advance notice a daily cadence', () => {
    const checkout = { planCode: 'creator_pro' as const, interval: 'day' as const, amountMinor: 1000, chargeMode: 'merchant' as const, couponAmountMinor: 500, couponPayments: 2, paidThroughAt: null }
    expect(chargeNoticeEmail({ checkout, cycle: 2, scheduledFor: NOW }).text).toContain('This is your last discounted payment; from 3 Dec 2026 ₹10 a day.')
  })
})

describe('an admin-only test price never reaches members or the public', () => {
  it('is left out of the public prices, their shared cache and the plan cards', async () => {
    await expect(loadPublicPlanPrices({ listActivePrices: async () => [...member, test] })).resolves.toEqual({ prices: member, available: true })
    const cached = createCachedActivePrices(((fn: () => unknown) => fn) as never, async () => [...member, test])
    await expect(cached()).resolves.toEqual(member)
    const summary = summarizePlanPrices([...member, { ...test, interval: 'month', amountMinor: 1000 }], 'creator_pro')
    expect(summary).toEqual({ month: 10000, half_year: null, year: 100000, currency: 'INR' })
  })

  it('is on the billing page only for a platform administrator, clearly labelled', async () => {
    const repository = {
      getSubjectBilling: vi.fn(async () => ({ access: null, accessIsCurrent: false, checkout: null, pendingCheckout: null, payments: [], trial: null })),
      listActivePrices: vi.fn(async () => member),
      getActivePrice: vi.fn(async (_plan: string, _interval: string, options: { includeAdminOnly?: boolean } = {}) => (options.includeAdminOnly ? test : null)),
    } as unknown as SubscriptionRepository
    const service = { isConfigured: async () => ({ configured: true as const, environment: 'sandbox' as const }) }

    const forMember = await loadPlanBillingView(subject, { repository, service, now: NOW, viewerId: subject.profileId, isPlatformAdmin: async () => false })
    expect(forMember.adminTestPrice).toBeUndefined()
    expect(repository.getActivePrice).not.toHaveBeenCalled()
    const anonymous = await loadPlanBillingView(subject, { repository, service, now: NOW })
    expect(anonymous.adminTestPrice).toBeUndefined()

    const forAdmin = await loadPlanBillingView(subject, { repository, service, now: NOW, viewerId: subject.profileId, isPlatformAdmin: async () => true })
    expect(forAdmin.adminTestPrice).toEqual({ amountMinor: 1000, label: 'Test price (admins only): ₹10 per day' })
    expect(repository.getActivePrice).toHaveBeenCalledWith('creator_pro', 'day', { includeAdminOnly: true })
    // The member prices on the page are the same either way.
    expect(forAdmin.prices).toEqual(forMember.prices)
  })

  it('is never one of the member prices in the view, even if handed in', () => {
    const view = buildPlanBillingView({ plan: 'creator_pro', billing: { access: null, accessIsCurrent: false, checkout: null, pendingCheckout: null, payments: [], trial: null }, prices: [...member, { ...test, interval: 'month' }], configured: true, now: NOW })
    expect(view.prices.month).toEqual({ id: member[0]!.id, amountMinor: 10000 })
    expect(view.adminTestPrice).toBeUndefined()
    // A member price passed as "the test price" is ignored.
    const wrong = buildPlanBillingView({ plan: 'creator_pro', billing: { access: null, accessIsCurrent: false, checkout: null, pendingCheckout: null, payments: [], trial: null }, prices: member, configured: true, now: NOW, adminTestPrice: member[0] })
    expect(wrong.adminTestPrice).toBeUndefined()
  })
})
