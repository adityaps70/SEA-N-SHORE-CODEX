import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ usePathname: () => '/home', useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }) }))
vi.mock('@/features/auth/actions', () => ({ signOut: vi.fn() }))
vi.mock('@/features/search/components/live-search-box', () => ({ LiveSearchBox: () => null }))

import { isCognitoProtectedRoute } from '@/lib/auth/cognito-proxy'
import { accountMenuItems } from './account-menu'
import { AppHeader } from './app-header'
import { isPhoneDetailRoute } from './mobile-routes'
import { SideDrawer } from './side-drawer'

afterEach(() => cleanup())
const viewer = { name: 'Placeholder Member', avatarUrl: null }

describe('the Opportunities menu entry', () => {
  it('comes right after Community in the phone drawer, only while the section is on for the member', () => {
    render(<SideDrawer open onClose={() => {}} viewer={viewer} showOpportunities />)
    const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href'))
    expect(hrefs[hrefs.indexOf('/community') + 1]).toBe('/opportunities')
    cleanup()
    render(<SideDrawer open onClose={() => {}} viewer={viewer} />)
    expect(screen.queryByRole('link', { name: 'Opportunities' })).toBeNull()
  })

  it('is in the desktop account menu, not in the top bar', () => {
    expect(accountMenuItems({ showOpportunities: true }).map((item) => item.href)).toContain('/opportunities')
    expect(accountMenuItems({}).map((item) => item.href)).not.toContain('/opportunities')
    render(<AppHeader unreadCount={0} viewer={viewer} showOpportunities />)
    expect(within(screen.getByRole('navigation', { name: 'Main' })).queryByRole('link', { name: /Opportunities/ })).toBeNull()
  })

  it('leads to signed-in pages, whose detail pages carry their own phone bar', () => {
    for (const path of ['/opportunities', '/opportunities/placeholder', '/opportunities/requests', '/opportunities/list-your-business']) expect(isCognitoProtectedRoute(path)).toBe(true)
    expect(isPhoneDetailRoute('/opportunities')).toBe(false)
    expect(isPhoneDetailRoute('/opportunities/placeholder')).toBe(true)
    expect(isPhoneDetailRoute('/opportunities/requests')).toBe(true)
    expect(isPhoneDetailRoute('/opportunities/list-your-business')).toBe(true)
  })
})
