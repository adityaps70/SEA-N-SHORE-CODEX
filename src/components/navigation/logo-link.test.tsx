import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ usePathname: () => '/home', useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('@/features/auth/actions', () => ({ signOut: vi.fn() }))
vi.mock('@/features/newsletter/components/newsletter-footer-signup', () => ({ NewsletterFooterSignup: () => null }))
vi.mock('@/features/messaging/components/messaging-dock', () => ({ MessagingDock: () => null }))
vi.mock('@/features/realtime/provider', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/realtime/provider')>(),
  MessagingRealtimeProvider: ({ children }: { children: React.ReactNode }) => children,
}))

import { fallbackAppChromeData } from './app-chrome-data'
import { MemberChrome } from './member-chrome'
import { PublicHeader } from './public-header'
import { SiteFooter } from './site-footer'

afterEach(() => cleanup())

const LOGO = { name: 'Sea N Shore home' }

/** The logo: a member goes to /home, a signed-out visitor to the landing page. */
describe('the Sea N Shore logo link', () => {
  it('goes to /home everywhere in the signed-in shell, on desktop and phone, and nothing there links to "/"', () => {
    const chrome = fallbackAppChromeData({ id: 'member-1' } as Parameters<typeof fallbackAppChromeData>[0])
    const { container } = render(<MemberChrome viewerId="member-1" chrome={chrome}><p>Page</p></MemberChrome>)
    const logos = screen.getAllByRole('link', LOGO)
    expect(logos).toHaveLength(2)
    for (const logo of logos) expect(logo).toHaveAttribute('href', '/home')
    // The phone's top bar, tabs and menu have no logo; whatever they link to, it is not the landing page.
    expect(container.querySelectorAll('a[href="/"]')).toHaveLength(0)
  })

  it('stays "/" for signed-out visitors', () => {
    render(<><PublicHeader /><SiteFooter signedIn={false} /></>)
    expect(within(screen.getByRole('banner')).getByRole('link', LOGO)).toHaveAttribute('href', '/')
    expect(within(screen.getByRole('contentinfo')).getByRole('link', LOGO)).toHaveAttribute('href', '/')
  })
})
