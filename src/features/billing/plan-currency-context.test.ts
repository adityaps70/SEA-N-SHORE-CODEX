// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db/client', () => ({ query: vi.fn(async () => []) }))
vi.mock('@/features/site-settings/repository', () => ({ siteSettingsRepository: { get: vi.fn(async () => ({ enabledAbroad: false })) } }))
vi.mock('@/features/payments/cashfree-config', () => ({ loadCashfreeConfig: vi.fn(async () => null) }))
vi.mock('@/features/tax/tax-settings', () => ({ lutForDate: vi.fn(async () => null) }))
vi.mock('@/features/countries/profile-country-repository', () => ({ profileCountryRepository: { getOwnCountries: vi.fn(async () => null) } }))

import { createPlanCurrencyContext, lockedCurrencyFrom, SWITCH_CACHE_MS } from './plan-currency-context'
import type { PlanPrice } from './subscription-types'

function price(planCode: PlanPrice['planCode'], interval: PlanPrice['interval'], currency: PlanPrice['currency']): PlanPrice {
  return { id: `${planCode}-${interval}-${currency}`, planCode, interval, amountMinor: 1000, currency, active: true, providerPlanId: null, providerEnvironment: null, createdBy: null, createdAt: '2026-12-06T00:00:00.000Z', adminOnly: false } as PlanPrice
}
const prices = (['creator_pro', 'organization_pro'] as const).flatMap((plan) =>
  (plan === 'creator_pro' ? ['month', 'year'] as const : ['month', 'half_year', 'year'] as const).flatMap((interval) => [price(plan, interval, 'INR'), price(plan, interval, 'USD')]))

function context(overrides: Partial<Parameters<typeof createPlanCurrencyContext>[0]> = {}) {
  return createPlanCurrencyContext({
    usdSwitchOn: async () => true,
    cashfreeInternational: async () => true,
    currentLut: async () => 'AD-TEST-LUT',
    memberCountry: async () => 'PH',
    organizationCountry: async () => 'PH',
    ...overrides,
  })
}
const headersFor = (country: string | null) => ({ get: (name: string) => (name.toLowerCase() === 'cloudfront-viewer-country' ? country : null) })

describe('plan currency on the server (owner, 6 Dec)', () => {
  it('India profile + foreign CloudFront location → INR', async () => {
    const ctx = context({ memberCountry: async () => 'IN' })
    expect(await ctx.currenciesForViewer({ viewerId: 'member', headers: headersFor('PH'), prices })).toEqual({ creator_pro: 'INR', organization_pro: 'INR' })
    expect(await ctx.currencyForSubject({ kind: 'profile', profileId: 'member' }, { prices })).toBe('INR')
  })

  it('foreign profile → USD, even when CloudFront says India', async () => {
    const ctx = context()
    expect(await ctx.currenciesForViewer({ viewerId: 'member', headers: headersFor('IN'), prices })).toEqual({ creator_pro: 'USD', organization_pro: 'USD' })
    expect(await ctx.currencyForSubject({ kind: 'profile', profileId: 'member' }, { prices })).toBe('USD')
  })

  it('Organization Pro follows the organization’s country', async () => {
    expect(await context({ organizationCountry: async () => 'IN' }).currencyForSubject({ kind: 'company', companyId: 'org' }, { prices })).toBe('INR')
    expect(await context({ memberCountry: async () => 'IN' }).currencyForSubject({ kind: 'company', companyId: 'org' }, { prices })).toBe('USD')
  })

  it('a signed-out visitor: CloudFront’s country (unknown → INR)', async () => {
    const ctx = context()
    expect((await ctx.currenciesForViewer({ viewerId: null, headers: headersFor('PH'), prices })).creator_pro).toBe('USD')
    expect((await ctx.currenciesForViewer({ viewerId: null, headers: headersFor('IN'), prices })).creator_pro).toBe('INR')
    expect((await ctx.currenciesForViewer({ viewerId: null, headers: null, prices })).creator_pro).toBe('INR')
  })

  it('switch off → INR for everyone', async () => {
    const ctx = context({ usdSwitchOn: async () => false })
    expect(await ctx.currenciesForViewer({ viewerId: null, headers: headersFor('PH'), prices })).toEqual({ creator_pro: 'INR', organization_pro: 'INR' })
    expect(await ctx.currencyForSubject({ kind: 'profile', profileId: 'member' }, { prices })).toBe('INR')
  })

  it('Cashfree international off, or no LUT for this year → INR', async () => {
    expect(await context({ cashfreeInternational: async () => false }).currencyForSubject({ kind: 'profile', profileId: 'm' }, { prices })).toBe('INR')
    expect(await context({ currentLut: async () => null }).currencyForSubject({ kind: 'profile', profileId: 'm' }, { prices })).toBe('INR')
  })

  it('no USD price set → INR', async () => {
    const inrOnly = prices.filter((p) => p.currency === 'INR')
    expect(await context().currencyForSubject({ kind: 'profile', profileId: 'm' }, { prices: inrOnly })).toBe('INR')
  })

  it('fails closed: an unreadable switch or country gives INR', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await context({ usdSwitchOn: async () => { throw new Error('db down') } }).currencyForSubject({ kind: 'profile', profileId: 'm' }, { prices })).toBe('INR')
    expect(await context({ memberCountry: async () => { throw new Error('db down') } }).currencyForSubject({ kind: 'profile', profileId: 'm' }, { prices })).toBe('INR')
    quiet.mockRestore()
  })

  it('keeps the switch for a minute, and forgets it when an admin changes it', async () => {
    let on = true
    let at = 1_000
    const ctx = context({ usdSwitchOn: async () => on, now: () => at })
    expect(await ctx.usdEnabled()).toBe(true)
    on = false
    expect(await ctx.usdEnabled()).toBe(true)
    at += SWITCH_CACHE_MS + 1
    expect(await ctx.usdEnabled()).toBe(false)
    on = true
    ctx.forgetSwitch()
    expect(await ctx.usdEnabled()).toBe(true)
  })

  it('a live Cashfree subscription keeps its currency (a VPN or the switch changes nothing)', async () => {
    const billing = { access: { billingProvider: 'cashfree' }, accessIsCurrent: true, checkout: { currency: 'USD' } } as never
    expect(lockedCurrencyFrom(billing)).toBe('USD')
    expect(await context({ usdSwitchOn: async () => false }).currencyForSubject({ kind: 'profile', profileId: 'm' }, { prices, billing })).toBe('USD')
    expect(lockedCurrencyFrom({ access: { billingProvider: 'cashfree' }, accessIsCurrent: false, checkout: { currency: 'USD' } } as never)).toBeNull()
  })
})
