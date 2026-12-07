import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { viewerCountryFromHeaders } from '@/features/account-security/request-context'
import { profileCountryRepository } from '@/features/countries/profile-country-repository'
import { loadCashfreeConfig } from '@/features/payments/cashfree-config'
import { lutForDate } from '@/features/tax/tax-settings'
import { siteSettingsRepository } from '@/features/site-settings/repository'
import {
  decidePlanCurrencies,
  decidePlanCurrency,
  memberBillingCountry,
  pricesInCurrencies,
  type PlanCurrency,
} from './plan-currency'
import { planForSubject, type BillingSubject, type PaidPlanCode } from './plans'
import type { SubjectBilling } from './subscription-repository'
import type { PlanPrice } from './subscription-types'

/**
 * Owner (6 Dec): the server side of plan-currency.ts. Every read fails closed: a setting, profile or organization
 * that cannot be read gives INR, so a fault never moves anyone to USD.
 */

type Row = QueryResultRow & Record<string, unknown>
type Query = (text: string, values?: readonly unknown[]) => Promise<Row[]>
type HeaderSource = Pick<Headers, 'get'>

export type PlanCurrencyDeps = {
  /** Admin › Billing › "USD prices for members outside India". */
  usdSwitchOn?: () => Promise<boolean>
  /** The Cashfree international flag (CASHFREE_INTERNATIONAL / the secret's "international"). */
  cashfreeInternational?: () => Promise<boolean>
  /**
   * The LUT ARN saved for the current financial year (Admin › Payments › Tax), or null. USD plan payments are
   * zero-rated exports under it, the same rule as USD courses: without one, USD stays off.
   */
  currentLut?: () => Promise<string | null>
  memberCountry?: (profileId: string) => Promise<string | null>
  organizationCountry?: (companyId: string) => Promise<string | null>
  now?: () => number
}

export const SWITCH_CACHE_MS = 60_000
export const SWITCH_TIMEOUT_MS = 2_000

const defaultQuery: Query = (text, values) => databaseQuery<Row>(text, values)

export function createPlanCurrencyContext(deps: PlanCurrencyDeps & { query?: Query } = {}) {
  const query = deps.query ?? defaultQuery
  const now = deps.now ?? Date.now
  const usdSwitchOn = deps.usdSwitchOn ?? (async () => (await siteSettingsRepository.get('usd_plan_prices')).enabledAbroad)
  const cashfreeInternational = deps.cashfreeInternational ?? (async () => Boolean((await loadCashfreeConfig())?.international))
  const currentLut = deps.currentLut ?? (() => lutForDate(new Date()))
  const memberCountry = deps.memberCountry
    ?? (async (profileId: string) => memberBillingCountry(await profileCountryRepository.getOwnCountries(profileId)))
  const organizationCountry = deps.organizationCountry ?? (async (companyId: string) => {
    const rows = await query(`select country from public.companies where id = $1::uuid limit 1`, [companyId])
    return typeof rows[0]?.country === 'string' ? rows[0].country : null
  })

  /**
   * Both switches on and an LUT saved for this financial year. The admin switch is read first, so nothing else is
   * asked while it is off. Public pages read this
   * on every view, so the answer is kept for SWITCH_CACHE_MS in this task (an admin change applies within a minute)
   * and a read that takes longer than SWITCH_TIMEOUT_MS counts as off.
   */
  let cachedSwitch: { value: boolean; until: number } | null = null
  async function usdEnabled(): Promise<boolean> {
    const at = now()
    if (cachedSwitch && cachedSwitch.until > at) return cachedSwitch.value
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const read = (async () => (await usdSwitchOn()) && await cashfreeInternational() && Boolean(await currentLut()))()
      read.catch(() => undefined)
      const value = await Promise.race([
        read,
        new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), SWITCH_TIMEOUT_MS) }),
      ])
      cachedSwitch = { value, until: at + SWITCH_CACHE_MS }
      return value
    } catch (error) {
      console.error('billing_usd_switch_unreadable', { message: error instanceof Error ? error.message : null })
      return false
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /** Admin › Billing: each condition on its own, read fresh (never cached), for the status panel. */
  async function usdStatus() {
    const [switchOn, international, lut] = await Promise.all([
      usdSwitchOn().catch(() => false),
      cashfreeInternational().catch(() => false),
      currentLut().catch(() => null),
    ])
    return { switchOn, international, lutArn: lut, live: switchOn && international && Boolean(lut) }
  }

  /** Forget the cached switch (after an admin changes it in this task). */
  function forgetSwitch() {
    cachedSwitch = null
  }

  async function safeCountry(read: () => Promise<string | null>) {
    try {
      return await read()
    } catch (error) {
      console.error('billing_country_unreadable', { message: error instanceof Error ? error.message : null })
      return null
    }
  }

  /** The country that decides a subject's plan currency: the member's profile or the organization's country. */
  function subjectCountry(subject: BillingSubject) {
    return safeCountry(() => subject.kind === 'profile' ? memberCountry(subject.profileId) : organizationCountry(subject.companyId))
  }

  /**
   * The currency a subject's next checkout uses (and its billing page shows). A live subscription keeps its own.
   * `billing` is the subject's billing state when the caller already has it.
   */
  async function currencyForSubject(subject: BillingSubject, input: { prices: readonly PlanPrice[]; billing?: Pick<SubjectBilling, 'access' | 'accessIsCurrent' | 'checkout'> | null }): Promise<PlanCurrency> {
    const plan = planForSubject(subject)
    const lockedCurrency = lockedCurrencyFrom(input.billing ?? null)
    if (lockedCurrency) return lockedCurrency
    const enabled = await usdEnabled()
    if (!enabled) return 'INR'
    return decidePlanCurrency({ usdEnabled: enabled, country: await subjectCountry(subject), prices: input.prices, plan })
  }

  /**
   * Pricing and /plans: one currency per plan for whoever is looking. A signed-in member: their profile country (for
   * both plan cards; Organization Pro's own billing page then follows the organization). A signed-out visitor:
   * CloudFront's viewer country.
   */
  async function currenciesForViewer(input: { viewerId: string | null; headers: HeaderSource | null; prices: readonly PlanPrice[] }): Promise<Record<PaidPlanCode, PlanCurrency>> {
    const enabled = await usdEnabled()
    if (!enabled) return { creator_pro: 'INR', organization_pro: 'INR' }
    const country = input.viewerId
      ? await safeCountry(() => memberCountry(input.viewerId!))
      : input.headers ? viewerCountryFromHeaders(input.headers) : null
    return decidePlanCurrencies({ usdEnabled: enabled, country, prices: input.prices })
  }

  /** Pricing, /plans and the landing page: the active prices in each plan's currency for this viewer. */
  async function pricesForViewer(input: { viewerId: string | null; headers: HeaderSource | null; prices: readonly PlanPrice[] }) {
    const currencies = await currenciesForViewer(input)
    return { currencies, prices: pricesInCurrencies(input.prices, currencies) }
  }

  return { usdEnabled, usdStatus, forgetSwitch, currencyForSubject, currenciesForViewer, pricesForViewer }
}

/** The currency of a subscription the subject has now (it never changes), else null. */
export function lockedCurrencyFrom(billing: Pick<SubjectBilling, 'access' | 'accessIsCurrent' | 'checkout'> | null): PlanCurrency | null {
  if (!billing?.accessIsCurrent || !billing.checkout) return null
  if (billing.access?.billingProvider !== 'cashfree') return null
  return billing.checkout.currency
}

/** The request's headers for CloudFront's viewer country, or null outside a request (never throws). */
export async function requestHeadersOrNull(): Promise<HeaderSource | null> {
  try {
    const { headers } = await import('next/headers')
    return await headers()
  } catch {
    return null
  }
}

export type PlanCurrencyContext = ReturnType<typeof createPlanCurrencyContext>

export const planCurrencyContext = createPlanCurrencyContext()
