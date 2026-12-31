import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requirePlatformAdministratorUser: vi.fn(),
  // When set, the admin gate answers with this country admin instead of a platform administrator.
  countryAccess: null as null | { kind: 'country'; user: { id: string }; countries: string[]; permissions: Record<string, 'view' | 'act'> },
  getAdminDashboardMetrics: vi.fn(),
  pathname: '/admin/users',
  opportunitiesOpen: false,
  countOpenBillingItems: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))

vi.mock('next/navigation', () => ({
  notFound: mocks.notFound,
  usePathname: () => mocks.pathname,
}))
// Round GP (Part C): pages check access through requireAdminAccess; here it follows the existing mock above.
vi.mock('@/features/admin/admin-access', async () => {
  const access = await import('@/features/admin/access')
  // Like the real gate: anyone who is not an administrator gets the not-found page.
  return {
    requireAdminAccess: async () => {
      if (mocks.countryAccess) return mocks.countryAccess
      try {
        return { kind: 'platform', user: await access.requirePlatformAdministratorUser() }
      } catch (error) {
        if (error instanceof Error && error.message === 'admin_forbidden') (await import('next/navigation')).notFound()
        throw error
      }
    },
  }
})
vi.mock('@/features/admin/access', () => ({
  requirePlatformAdministratorUser: mocks.requirePlatformAdministratorUser,
}))
vi.mock('@/features/opportunities/switch', () => ({ opportunitiesOpenFor: async () => mocks.opportunitiesOpen }))
vi.mock('@/features/opportunities/review-repository', () => ({ reviewRepository: { counts: async () => ({ waiting: 6, reported: 1, live: 3, all: 9 }) } }))
vi.mock('@/features/billing/needs-attention-repository', () => ({ needsAttentionRepository: { countOpen: mocks.countOpenBillingItems } }))
vi.mock('@/features/admin/repository', () => ({
  adminRepository: { getAdminDashboardMetrics: mocks.getAdminDashboardMetrics },
}))

import AdminLayout from './layout'

const metrics = {
  pendingOrganizations: 2,
  changesRequested: 0,
  approvedOrganizations: 3,
  suspendedOrganizations: 0,
  pendingAccessRequests: 1,
  openReports: 4,
  reviewingReports: 1,
  highPriorityReports: 0,
  reportsLast24h: 0,
  activePosts: 25,
  publishedJobs: 4,
  publishedEvents: 1,
}

afterEach(() => cleanup())

describe('admin route boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.pathname = '/admin/users'
    mocks.requirePlatformAdministratorUser.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      cognitoSub: 'sub-admin',
      email: 'admin@example.com',
    })
    mocks.getAdminDashboardMetrics.mockResolvedValue(metrics)
    mocks.countryAccess = null
    mocks.opportunitiesOpen = false
    mocks.countOpenBillingItems.mockResolvedValue(0)
  })

  it('lists Opportunities, with what is waiting, only while that section is switched on, and never for country admins', async () => {
    render(await AdminLayout({ children: <div /> }))
    expect(screen.queryByRole('link', { name: /Opportunities/ })).toBeNull()
    cleanup()

    mocks.opportunitiesOpen = true
    render(await AdminLayout({ children: <div /> }))
    expect(screen.getByRole('link', { name: /Opportunities/ })).toHaveAttribute('href', '/admin/opportunities')
    expect(screen.getByLabelText('7 waiting')).toBeInTheDocument()
    cleanup()

    mocks.countryAccess = { kind: 'country', user: { id: '22222222-2222-4222-8222-222222222222' }, countries: ['PH'], permissions: { access: 'act' } }
    render(await AdminLayout({ children: <div /> }))
    expect(screen.queryByRole('link', { name: /Opportunities/ })).toBeNull()
  })

  it('gives a country admin with Moderation the All posts link right after it, and nothing else they lack', async () => {
    mocks.countryAccess = { kind: 'country', user: { id: '22222222-2222-4222-8222-222222222222' }, countries: ['PH'], permissions: { moderation: 'view', events: 'act' } }
    render(await AdminLayout({ children: <div /> }))

    const hrefs = within(screen.getByRole('navigation', { name: 'Admin navigation' })).getAllByRole('link').map((link) => link.getAttribute('href'))
    expect(hrefs).toContain('/admin/posts')
    expect(hrefs.indexOf('/admin/posts')).toBe(hrefs.indexOf('/admin/moderation') + 1)
    expect(hrefs).not.toContain('/admin/deleted-content')
    expect(hrefs).not.toContain('/admin/users')
  })

  it('gives a country admin without Moderation no All posts link', async () => {
    mocks.countryAccess = { kind: 'country', user: { id: '22222222-2222-4222-8222-222222222222' }, countries: ['PH'], permissions: { events: 'act' } }
    render(await AdminLayout({ children: <div /> }))

    const hrefs = within(screen.getByRole('navigation', { name: 'Admin navigation' })).getAllByRole('link').map((link) => link.getAttribute('href'))
    expect(hrefs).not.toContain('/admin/posts')
    expect(hrefs).toContain('/admin/events')
  })

  it('renders the admin workspace for an authorized administrator', async () => {
    render(await AdminLayout({ children: <div>Restricted workspace</div> }))

    expect(screen.getByText('Restricted workspace')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Deleted content' })).toHaveAttribute('href', '/admin/deleted-content')
    expect(screen.getByRole('link', { name: /Access requests/ })).toHaveAttribute('href', '/admin/access')
    expect(screen.getByRole('link', { name: 'Payments' })).toHaveAttribute('href', '/admin/payments')
    // Round 9B: community groups get their own admin section, right after Organizations.
    expect(screen.getByRole('link', { name: 'Communities' })).toHaveAttribute('href', '/admin/communities')
    const hrefs = within(screen.getByRole('navigation', { name: 'Admin navigation' })).getAllByRole('link').map((link) => link.getAttribute('href'))
    expect(hrefs.indexOf('/admin/communities')).toBe(hrefs.indexOf('/admin/organizations') + 1)
    // Admin › All posts sits right after Moderation.
    expect(screen.getByRole('link', { name: 'All posts' })).toHaveAttribute('href', '/admin/posts')
    expect(hrefs.indexOf('/admin/posts')).toBe(hrefs.indexOf('/admin/moderation') + 1)
    expect(mocks.notFound).not.toHaveBeenCalled()
  })

  it('highlights only the section being viewed', async () => {
    render(await AdminLayout({ children: <div /> }))

    expect(screen.getByRole('link', { name: 'Users' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Overview' })).not.toHaveAttribute('aria-current')
    expect(screen.getByRole('link', { name: /Moderation/ })).not.toHaveAttribute('aria-current')
  })

  it('marks Overview as current only on the overview itself', async () => {
    mocks.pathname = '/admin'
    render(await AdminLayout({ children: <div /> }))

    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page')
  })

  it('shows waiting counts for queues that have work', async () => {
    render(await AdminLayout({ children: <div /> }))

    expect(screen.getByLabelText('5 waiting')).toBeInTheDocument()
    expect(screen.getByLabelText('2 waiting')).toBeInTheDocument()
    expect(screen.getByLabelText('1 waiting')).toBeInTheDocument()
  })

  it('shows the number of open Needs attention items on Billing, for platform administrators only (owner, 31 Dec)', async () => {
    mocks.countOpenBillingItems.mockResolvedValue(3)
    render(await AdminLayout({ children: <div /> }))
    const billing = screen.getByRole('link', { name: /^Billing/ })
    expect(billing).toHaveAttribute('href', '/admin/billing')
    expect(within(billing).getByLabelText('3 waiting')).toHaveTextContent('3')
    expect(within(screen.getByRole('link', { name: /^Payments/ })).queryByLabelText(/waiting/)).toBeNull()
    cleanup()

    // Nothing open: no number. A failed read: no number, and the console still renders.
    mocks.countOpenBillingItems.mockResolvedValue(0)
    render(await AdminLayout({ children: <div /> }))
    expect(within(screen.getByRole('link', { name: /^Billing/ })).queryByLabelText(/waiting/)).toBeNull()
    cleanup()
    mocks.countOpenBillingItems.mockRejectedValue(new Error('db down'))
    render(await AdminLayout({ children: <div>Still here</div> }))
    expect(screen.getByText('Still here')).toBeInTheDocument()
    expect(within(screen.getByRole('link', { name: /^Billing/ })).queryByLabelText(/waiting/)).toBeNull()
    cleanup()

    mocks.countOpenBillingItems.mockClear()
    mocks.countryAccess = { kind: 'country', user: { id: '22222222-2222-4222-8222-222222222222' }, countries: ['PH'], permissions: { access: 'act' } }
    render(await AdminLayout({ children: <div /> }))
    expect(screen.queryByRole('link', { name: /^Billing/ })).toBeNull()
    expect(mocks.countOpenBillingItems).not.toHaveBeenCalled()
  })

  it('still renders when queue counts cannot be loaded', async () => {
    mocks.getAdminDashboardMetrics.mockRejectedValueOnce(new Error('db down'))
    render(await AdminLayout({ children: <div>Still here</div> }))

    expect(screen.getByText('Still here')).toBeInTheDocument()
    expect(screen.queryByLabelText(/waiting/)).not.toBeInTheDocument()
  })

  it('gives phones an "Admin · section" page bar, the works-best-on-a-computer note and chip-style section links', async () => {
    render(await AdminLayout({ children: <div /> }))

    expect(screen.getByText('Admin · Users')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/admin')
    const note = screen.getByRole('note')
    expect(note).toHaveTextContent('Admin works best on a computer. Everything still works here.')
    expect(note).toHaveClass('md:hidden', 'bg-amber-50')
    const users = screen.getByRole('link', { name: 'Users' })
    expect(users).toHaveClass('max-md:rounded-full', 'max-md:!bg-navy-950')
    expect(screen.getByRole('navigation', { name: 'Admin navigation' })).toHaveClass('overflow-x-auto')
  })

  it('names the section for deeper admin pages and sends the overview back home', async () => {
    mocks.pathname = '/admin/payments/payouts/review'
    render(await AdminLayout({ children: <div /> }))
    expect(screen.getByText('Admin · Payments')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/admin/payments/payouts')
    cleanup()

    mocks.pathname = '/admin'
    render(await AdminLayout({ children: <div /> }))
    expect(screen.getByText('Admin · Overview')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/home')
  })

  it('returns not found for a signed-in user without administrator access', async () => {
    mocks.requirePlatformAdministratorUser.mockRejectedValueOnce(new Error('admin_forbidden'))

    await expect(AdminLayout({ children: <div>Restricted workspace</div> })).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mocks.notFound).toHaveBeenCalledTimes(1)
  })
})
