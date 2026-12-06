import { listCachedActivePrices } from './plan-price-cache'
import type { PlanPrice } from './subscription-types'

export type PublicPlanPrices = { prices: PlanPrice[]; available: boolean }

/** A public page must stay fast even when the database is slow or unreachable. */
export const PUBLIC_PRICES_TIMEOUT_MS = 4000

/**
 * Active plan prices for the public landing and /pricing pages, from the shared five-minute
 * cache (plan-price-cache.ts). Never throws: when the prices cannot be read in time, returns
 * `available: false` so the page shows its fallback text.
 */
export async function loadPublicPlanPrices({
  listActivePrices = listCachedActivePrices,
  timeoutMs = PUBLIC_PRICES_TIMEOUT_MS,
}: {
  listActivePrices?: () => Promise<PlanPrice[]>
  timeoutMs?: number
} = {}): Promise<PublicPlanPrices> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out reading plan prices')), timeoutMs)
  })
  const read = Promise.resolve().then(listActivePrices)
  // If the timeout wins, a later rejection of the read must not become unhandled.
  read.catch(() => undefined)

  try {
    const rows = await Promise.race([read, timeout])
    // Owner (2 Dec): an admin-only test price is never public (listActivePrices already leaves it out).
    // Owner (6 Dec): INR and USD prices both come back; each page keeps only the viewer's currency per plan
    // (planCurrencyContext.pricesForViewer), which is INR for everyone until USD is switched on.
    const prices = rows.filter((price) => price.active !== false && !price.adminOnly && (price.currency === 'INR' || price.currency === 'USD') && Number.isInteger(price.amountMinor) && price.amountMinor > 0)
    return { prices, available: prices.some((price) => price.currency === 'INR') }
  } catch (error) {
    console.error('pricing_prices_unavailable', { message: error instanceof Error ? error.message : null })
    return { prices: [], available: false }
  } finally {
    if (timer) clearTimeout(timer)
  }
}
