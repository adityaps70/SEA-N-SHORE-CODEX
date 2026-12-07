// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  chargedInLabel,
  currencyForCountry,
  decidePlanCurrencies,
  decidePlanCurrency,
  memberBillingCountry,
  pricesInCurrencies,
  usdPricesComplete,
} from './plan-currency'
import type { PlanPrice } from './subscription-types'

function price(planCode: PlanPrice['planCode'], interval: PlanPrice['interval'], currency: PlanPrice['currency'], extra: Partial<PlanPrice> = {}): PlanPrice {
  return {
    id: `${planCode}-${interval}-${currency}`,
    planCode,
    interval,
    amountMinor: currency === 'USD' ? 1500 : 100000,
    currency,
    active: true,
    providerPlanId: null,
    providerEnvironment: null,
    createdBy: null,
    createdAt: '2026-12-06T00:00:00.000Z',
    adminOnly: false,
    ...extra,
  } as PlanPrice
}

const inrCreator = [price('creator_pro', 'month', 'INR'), price('creator_pro', 'year', 'INR')]
const usdCreator = [price('creator_pro', 'month', 'USD'), price('creator_pro', 'year', 'USD')]
const inrOrg = [price('organization_pro', 'month', 'INR'), price('organization_pro', 'half_year', 'INR'), price('organization_pro', 'year', 'INR')]
const usdOrg = [price('organization_pro', 'month', 'USD'), price('organization_pro', 'half_year', 'USD'), price('organization_pro', 'year', 'USD')]
const allPrices = [...inrCreator, ...usdCreator, ...inrOrg, ...usdOrg]

describe('USD prices for members outside India (owner, 6 Dec)', () => {
  it('India profile + foreign location → INR (a seafarer abroad or at sea keeps rupees)', () => {
    // Residence abroad but Indian nationality, or India as residence: billing country is India.
    expect(memberBillingCountry({ countryOfResidence: 'AE', nationality: 'IN' })).toBe('IN')
    expect(memberBillingCountry({ countryOfResidence: 'IN', nationality: 'PH' })).toBe('IN')
    const country = memberBillingCountry({ countryOfResidence: 'SG', nationality: 'in' })
    expect(decidePlanCurrency({ usdEnabled: true, country, prices: allPrices, plan: 'creator_pro' })).toBe('INR')
  })

  it('foreign profile → USD', () => {
    const country = memberBillingCountry({ countryOfResidence: 'PH', nationality: 'PH' })
    expect(country).toBe('PH')
    expect(decidePlanCurrency({ usdEnabled: true, country, prices: allPrices, plan: 'creator_pro' })).toBe('USD')
    expect(decidePlanCurrency({ usdEnabled: true, country: 'PH', prices: allPrices, plan: 'organization_pro' })).toBe('USD')
  })

  it('switch off → INR for everyone', () => {
    for (const country of ['PH', 'US', 'IN', null]) {
      expect(decidePlanCurrency({ usdEnabled: false, country, prices: allPrices, plan: 'creator_pro' })).toBe('INR')
    }
    expect(decidePlanCurrencies({ usdEnabled: false, country: 'PH', prices: allPrices })).toEqual({ creator_pro: 'INR', organization_pro: 'INR' })
  })

  it('no USD price set → INR', () => {
    expect(decidePlanCurrency({ usdEnabled: true, country: 'PH', prices: [...inrCreator, ...inrOrg], plan: 'creator_pro' })).toBe('INR')
  })

  it('a USD price missing for one interval the plan sells in INR → INR (never a mix)', () => {
    const partial = [...inrOrg, price('organization_pro', 'month', 'USD'), price('organization_pro', 'year', 'USD')]
    expect(usdPricesComplete(partial, 'organization_pro')).toBe(false)
    expect(decidePlanCurrency({ usdEnabled: true, country: 'PH', prices: partial, plan: 'organization_pro' })).toBe('INR')
    // Inactive or admin-only USD prices do not count.
    const inactive = [...inrCreator, price('creator_pro', 'month', 'USD'), price('creator_pro', 'year', 'USD', { active: false })]
    expect(usdPricesComplete(inactive, 'creator_pro')).toBe(false)
  })

  it('no profile country, an unknown country, or India → INR', () => {
    expect(memberBillingCountry({ countryOfResidence: null, nationality: null })).toBeNull()
    expect(memberBillingCountry(null)).toBeNull()
    for (const country of [null, '', 'XX', 'IN', 'in', 'India']) expect(currencyForCountry(country)).toBe('INR')
    expect(currencyForCountry('ph')).toBe('USD')
  })

  it('a subscription keeps its currency whatever the switch or country says now', () => {
    expect(decidePlanCurrency({ usdEnabled: false, country: 'IN', prices: inrCreator, plan: 'creator_pro', lockedCurrency: 'USD' })).toBe('USD')
    expect(decidePlanCurrency({ usdEnabled: true, country: 'PH', prices: allPrices, plan: 'creator_pro', lockedCurrency: 'INR' })).toBe('INR')
  })

  it('shows each plan only in its own currency, and says how it is charged', () => {
    const shown = pricesInCurrencies(allPrices, { creator_pro: 'USD', organization_pro: 'INR' })
    expect(shown.filter((p) => p.planCode === 'creator_pro').every((p) => p.currency === 'USD')).toBe(true)
    expect(shown.filter((p) => p.planCode === 'organization_pro').every((p) => p.currency === 'INR')).toBe(true)
    expect(pricesInCurrencies(allPrices, {}).every((p) => p.currency === 'INR')).toBe(true)
    expect(chargedInLabel('USD')).toBe('Charged in US dollars (USD)')
    expect(chargedInLabel('INR')).toBe('Charged in Indian rupees (INR)')
  })
})
