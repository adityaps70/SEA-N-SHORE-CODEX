// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ load: vi.fn(), subscriptionsCheckout: vi.fn() }))
vi.mock('@/features/payments/components/gateway-checkout', () => ({ loadCashfreeCheckout: mocks.load }))

import { CASHFREE_TAB_NAME, openSubscriptionCheckout } from './subscription-sdk'

function fakeTab() {
  const body = document.implementation.createHTMLDocument('').body
  return { closed: false, close: vi.fn(), opener: window as unknown, document: { title: '', body } }
}

describe('openSubscriptionCheckout (owner 14 Dec: same-tab fallback when the new tab is blocked)', () => {
  let open: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    mocks.subscriptionsCheckout.mockResolvedValue({ redirect: true })
    mocks.load.mockResolvedValue(() => ({ subscriptionsCheckout: mocks.subscriptionsCheckout }))
    open = vi.spyOn(window, 'open')
  })

  afterEach(() => {
    open.mockRestore()
    vi.clearAllMocks()
  })

  it('opens the named tab inside the click, before the script loads, and sends Cashfree there', async () => {
    const tab = fakeTab()
    open.mockReturnValue(tab as unknown as Window)
    const pending = openSubscriptionCheckout({ subscriptionSessionId: 's1', mode: 'production', target: '_blank' })
    // Synchronous: still part of the member's click, so the pop-up blocker allows it.
    expect(open).toHaveBeenCalledWith('', CASHFREE_TAB_NAME)
    expect(await pending).toEqual({ outcome: 'opened', target: '_blank' })
    expect(mocks.subscriptionsCheckout).toHaveBeenCalledWith({ subsSessionId: 's1', redirectTarget: CASHFREE_TAB_NAME })
    expect(tab.opener).toBeNull()
    expect(tab.document.body.textContent).toBe('Opening Cashfree…')
    expect(tab.close).not.toHaveBeenCalled()
  })

  it('sends this tab to Cashfree when the browser blocks the new tab', async () => {
    open.mockReturnValue(null)
    expect(await openSubscriptionCheckout({ subscriptionSessionId: 's1', mode: 'sandbox', target: '_blank' })).toEqual({ outcome: 'opened', target: '_self' })
    expect(mocks.subscriptionsCheckout).toHaveBeenCalledWith({ subsSessionId: 's1', redirectTarget: '_self' })
  })

  it('treats a tab that closed at once, or a throwing window.open, as blocked', async () => {
    open.mockReturnValueOnce({ ...fakeTab(), closed: true } as unknown as Window)
    expect(await openSubscriptionCheckout({ subscriptionSessionId: 's1', mode: 'sandbox', target: '_blank' })).toEqual({ outcome: 'opened', target: '_self' })
    open.mockImplementationOnce(() => { throw new Error('blocked') })
    expect(await openSubscriptionCheckout({ subscriptionSessionId: 's2', mode: 'sandbox', target: '_blank' })).toEqual({ outcome: 'opened', target: '_self' })
    expect(mocks.subscriptionsCheckout).toHaveBeenLastCalledWith({ subsSessionId: 's2', redirectTarget: '_self' })
  })

  it('opens no tab when this tab was asked for', async () => {
    expect(await openSubscriptionCheckout({ subscriptionSessionId: 's1', mode: 'sandbox', target: '_self' })).toEqual({ outcome: 'opened', target: '_self' })
    expect(open).not.toHaveBeenCalled()
    expect(mocks.subscriptionsCheckout).toHaveBeenCalledWith({ subsSessionId: 's1', redirectTarget: '_self' })
  })

  it('closes the empty tab when Cashfree reports an error or its script cannot load', async () => {
    const first = fakeTab()
    open.mockReturnValueOnce(first as unknown as Window)
    mocks.subscriptionsCheckout.mockResolvedValueOnce({ error: { message: 'Session expired.' } })
    expect(await openSubscriptionCheckout({ subscriptionSessionId: 's1', mode: 'sandbox', target: '_blank' })).toEqual({ outcome: 'error', message: 'Session expired.' })
    expect(first.close).toHaveBeenCalled()

    const second = fakeTab()
    open.mockReturnValueOnce(second as unknown as Window)
    mocks.load.mockRejectedValueOnce(new Error('cashfree_checkout_unavailable'))
    expect(await openSubscriptionCheckout({ subscriptionSessionId: 's1', mode: 'sandbox', target: '_blank' })).toEqual({ outcome: 'unavailable' })
    expect(second.close).toHaveBeenCalled()
  })

  it('reloads a tab left on Cashfree from an earlier try without touching its page', async () => {
    const tab = { closed: false, close: vi.fn(), set opener(_value: unknown) { throw new Error('cross-origin') }, get document(): never { throw new Error('cross-origin') } }
    open.mockReturnValue(tab as unknown as Window)
    expect(await openSubscriptionCheckout({ subscriptionSessionId: 's1', mode: 'sandbox', target: '_blank' })).toEqual({ outcome: 'opened', target: '_blank' })
    expect(mocks.subscriptionsCheckout).toHaveBeenCalledWith({ subsSessionId: 's1', redirectTarget: CASHFREE_TAB_NAME })
  })
})
