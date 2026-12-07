/**
 * USD prices for members outside India (owner, 6 Dec). Pure code, safe to import from client components.
 *
 * Which currency a plan is shown and charged in:
 * 1. Nothing changes until BOTH switches are on: Admin › Billing › "USD prices for members outside India" (site setting
 *    usd_plan_prices, off by default) and the Cashfree international flag. While either is off, everyone gets INR.
 *    Like USD courses, an LUT must also be saved for the current financial year (USD payments are zero-rated exports
 *    under it); without one USD stays off.
 * 2. A subscription that already exists keeps its currency (and its price) for good: renewals, plan changes and the
 *    billing page all use the currency of the subject's live checkout.
 * 3. Otherwise the country decides, never the browser:
 *    - Creator Pro (a signed-in member): the member's own profile. India as country of residence OR nationality → INR,
 *      so a seafarer abroad or at sea with India on their profile always gets INR. Another country → USD. No country
 *      on the profile → INR.
 *    - Organization Pro: the organization's country. India or not set → INR; another country → USD.
 *    - A signed-out visitor (Pricing): CloudFront's viewer country. India or unknown → INR; another country → USD.
 *    A VPN or travelling changes none of these for a signed-in member, and the currency is fixed on the checkout.
 * 4. USD only when an admin has set an active USD price for EVERY interval the plan sells in INR. Until then the plan
 *    stays INR (never a mix of currencies on one plan).
 */
import type { PaymentCurrency } from '@/features/payments/types'
import { isPublicBillingInterval, PAID_PLAN_CODES, type PaidPlanCode } from './plans'
import type { PlanPrice } from './subscription-types'

export type PlanCurrency = PaymentCurrency
export const PLAN_CURRENCIES: readonly PlanCurrency[] = ['INR', 'USD']

export function isPlanCurrency(value: unknown): value is PlanCurrency {
  return value === 'INR' || value === 'USD'
}

/** India (or no country) → INR; any other two-letter country → USD. */
export function currencyForCountry(country: string | null | undefined): PlanCurrency {
  const code = (country ?? '').trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(code) || code === 'XX' || code === 'IN') return 'INR'
  return 'USD'
}

/** A member's country for billing: India when either profile field says India, else the first country they gave. */
export function memberBillingCountry(profile: { countryOfResidence: string | null; nationality: string | null } | null | undefined): string | null {
  if (!profile) return null
  const residence = profile.countryOfResidence?.trim().toUpperCase() || null
  const nationality = profile.nationality?.trim().toUpperCase() || null
  if (residence === 'IN' || nationality === 'IN') return 'IN'
  return residence ?? nationality
}

/** True when an active USD price exists for every public interval the plan sells in INR (and it sells at least one). */
export function usdPricesComplete(prices: readonly PlanPrice[], plan: PaidPlanCode) {
  const live = prices.filter((price) => price.planCode === plan && price.active !== false && !price.adminOnly && isPublicBillingInterval(price.interval))
  const inrIntervals = new Set(live.filter((price) => price.currency === 'INR').map((price) => price.interval))
  const usdIntervals = new Set(live.filter((price) => price.currency === 'USD').map((price) => price.interval))
  if (!inrIntervals.size) return false
  return [...inrIntervals].every((interval) => usdIntervals.has(interval))
}

export type PlanCurrencyInput = {
  /** Both switches on (admin switch AND Cashfree international) and this financial year's LUT saved. */
  usdEnabled: boolean
  /** The country that decides (profile, organization or CloudFront, see above), or null. */
  country: string | null
  prices: readonly PlanPrice[]
  plan: PaidPlanCode
  /** The currency of the subject's live subscription, if it has one: it never changes. */
  lockedCurrency?: PlanCurrency | null
}

export function decidePlanCurrency(input: PlanCurrencyInput): PlanCurrency {
  if (input.lockedCurrency) return input.lockedCurrency
  if (!input.usdEnabled) return 'INR'
  if (currencyForCountry(input.country) !== 'USD') return 'INR'
  return usdPricesComplete(input.prices, input.plan) ? 'USD' : 'INR'
}

/** One currency per plan for a viewer (Pricing, /plans): both plans decided by the same country. */
export function decidePlanCurrencies(input: Omit<PlanCurrencyInput, 'plan' | 'lockedCurrency'> & {
  locked?: Partial<Record<PaidPlanCode, PlanCurrency | null>>
}): Record<PaidPlanCode, PlanCurrency> {
  return Object.fromEntries(PAID_PLAN_CODES.map((plan) => [plan, decidePlanCurrency({ ...input, plan, lockedCurrency: input.locked?.[plan] ?? null })])) as Record<PaidPlanCode, PlanCurrency>
}

/** The prices to show: for each plan, only the ones in that plan's currency. */
export function pricesInCurrencies(prices: readonly PlanPrice[], currencies: Partial<Record<PaidPlanCode, PlanCurrency>>): PlanPrice[] {
  return prices.filter((price) => price.currency === (currencies[price.planCode] ?? 'INR'))
}

/** "Charged in US dollars (USD)" / "Charged in Indian rupees (INR)": said at checkout and on receipts. */
export function chargedInLabel(currency: PlanCurrency) {
  return currency === 'USD' ? 'Charged in US dollars (USD)' : 'Charged in Indian rupees (INR)'
}
