'use client'

import { loadCashfreeCheckout } from '@/features/payments/components/gateway-checkout'

/**
 * Opens Cashfree's hosted auto-pay (mandate) approval with the JS SDK v3:
 *   Cashfree({ mode }).subscriptionsCheckout({ subsSessionId, redirectTarget })
 * The SDK posts a hidden form to Cashfree with `target` set to redirectTarget, so it cannot tell when the browser
 * blocks a new tab (owner, 14 Dec: Chrome blocked the first click; "Reopen Cashfree window" worked). For a new tab we
 * therefore open an empty, named tab ourselves first, synchronously (still inside the member's click, before the SDK
 * script loads), and point the form at that name. window.open says for certain whether the tab was blocked: when it
 * was, this tab goes to Cashfree instead (same-tab fallback), and Cashfree's return link brings the member back.
 * The result is never proof of anything: the page then asks the server, which asks Cashfree.
 */

export type SubscriptionRedirectTarget = '_blank' | '_self'

export type SubscriptionCheckoutOutcome =
  /** The approval page opened in a new tab ('_blank'), or this tab is being sent to it ('_self'). */
  | { outcome: 'opened'; target: SubscriptionRedirectTarget }
  /** Cashfree reported an error (session expired…). */
  | { outcome: 'error'; message: string | null }
  /** The Cashfree script could not load. Nothing was charged. */
  | { outcome: 'unavailable' }

type SubscriptionsCheckoutResult = { error?: { message?: string }; redirect?: boolean } | undefined

type CashfreeWithSubscriptions = {
  subscriptionsCheckout?: (options: { subsSessionId: string; redirectTarget: string }) => Promise<SubscriptionsCheckoutResult>
}

/** The name of the tab the approval opens in. Reused, so "Reopen Cashfree window" brings back the same tab. */
export const CASHFREE_TAB_NAME = 'seanshore_cashfree_autopay'

/**
 * Opens the empty tab the approval will load into, or null when the browser blocked it. Must run before any await, so
 * it still counts as part of the member's click.
 */
function reserveTab(): Window | null {
  let tab: Window | null = null
  try {
    tab = window.open('', CASHFREE_TAB_NAME)
  } catch {
    return null
  }
  if (!tab || tab.closed) return null
  try {
    // Cashfree's page needs no link back to ours (the same as a plain new tab).
    tab.opener = null
    if (tab.document?.body && !tab.document.body.textContent) {
      tab.document.title = 'Opening Cashfree…'
      tab.document.body.textContent = 'Opening Cashfree…'
    }
  } catch {
    // A tab left on Cashfree from an earlier try is another site's page: it is simply loaded again.
  }
  return tab
}

function closeTab(tab: Window | null) {
  try {
    tab?.close()
  } catch {
    // Nothing to do: the member can close it.
  }
}

export async function openSubscriptionCheckout(input: {
  subscriptionSessionId: string
  mode: 'sandbox' | 'production'
  target: SubscriptionRedirectTarget
}): Promise<SubscriptionCheckoutOutcome> {
  // Synchronous, before the first await (see above).
  const tab = input.target === '_blank' ? reserveTab() : null
  const target: SubscriptionRedirectTarget = input.target === '_blank' && !tab ? '_self' : input.target
  let factory: Awaited<ReturnType<typeof loadCashfreeCheckout>>
  try {
    factory = await loadCashfreeCheckout()
  } catch {
    closeTab(tab)
    return { outcome: 'unavailable' }
  }
  try {
    const cashfree = factory({ mode: input.mode }) as unknown as CashfreeWithSubscriptions
    if (typeof cashfree.subscriptionsCheckout !== 'function') {
      closeTab(tab)
      return { outcome: 'unavailable' }
    }
    const result = await cashfree.subscriptionsCheckout({ subsSessionId: input.subscriptionSessionId, redirectTarget: tab ? CASHFREE_TAB_NAME : target })
    if (result?.error) {
      closeTab(tab)
      return { outcome: 'error', message: result.error.message ?? null }
    }
    return { outcome: 'opened', target }
  } catch (error) {
    closeTab(tab)
    return { outcome: 'error', message: error instanceof Error ? error.message : null }
  }
}
