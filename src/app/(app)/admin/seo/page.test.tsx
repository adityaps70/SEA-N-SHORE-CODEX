import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  google: vi.fn(),
  access: vi.fn(async () => ({ kind: 'platform', user: { id: 'admin-1' } })),
}))

vi.mock('@/features/admin/admin-access', () => ({ requireAdminAccess: mocks.access }))
vi.mock('@/features/seo-dashboard/dashboard', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/seo-dashboard/dashboard')>(),
  loadSeoDashboard: mocks.load,
  loadGoogleConnectionStatus: mocks.google,
}))
vi.mock('@/features/seo-dashboard/google-actions', () => ({ disconnectGoogleAccountAction: vi.fn(), refreshGoogleDataNowAction: vi.fn() }))

import { emptyIndexingReport, emptySearchReport, sampleIndexingReport, samplePageSpeed, sampleSearchReport, sampleVisitReport } from '@/features/seo-dashboard/sample-data'
import AdminSeoPage from './page'

function dashboard(overrides: Record<string, unknown> = {}) {
  return {
    range: 28,
    signedOutOnly: false,
    visits: { data: sampleVisitReport('2026-11-12', '2026-12-09'), sample: false, empty: false },
    search: { data: sampleSearchReport('2026-11-10', '2026-12-07'), sample: true, empty: false },
    indexing: { data: sampleIndexingReport(), sample: true, empty: false },
    pageSpeed: { data: samplePageSpeed(), sample: true, empty: false },
    sync: [],
    searchProperties: null,
    notices: [],
    tablesReady: true,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.load.mockResolvedValue(dashboard())
  mocks.google.mockResolvedValue({ configured: true, tableReady: true, connection: null })
})
afterEach(cleanup)

describe('Admin › SEO (SEO round 1, item 10)', () => {
  it('is for platform administrators and reads the chosen period and visitors', async () => {
    render(await AdminSeoPage({ searchParams: Promise.resolve({ range: '90', visitors: 'signed-out' }) }))
    expect(mocks.access).toHaveBeenCalledWith('platform')
    expect(mocks.load).toHaveBeenCalledWith({ range: 90, signedOutOnly: true })
    expect(within(screen.getByRole('navigation', { name: 'Period' })).getByRole('link', { name: 'Last 90 days' })).toHaveAttribute('aria-current', 'true')
    expect(within(screen.getByRole('navigation', { name: 'Period' })).getByRole('link', { name: 'Last 7 days' })).toHaveAttribute('href', '/admin/seo?range=7&visitors=signed-out')
  })

  it('marks every section that shows sample data', async () => {
    render(await AdminSeoPage({ searchParams: Promise.resolve({}) }))
    const visits = screen.getByRole('heading', { name: 'Visits' }).closest('section')!
    expect(within(visits).queryByText('Sample data')).toBeNull()
    for (const name of ['Google search', 'Google index', 'Page speed']) {
      expect(within(screen.getByRole('heading', { name }).closest('section')!).getByText('Sample data')).toBeVisible()
    }
  })

  it('shows Google Jobs numbers, the owner notices and the migration note', async () => {
    mocks.load.mockResolvedValue(dashboard({ tablesReady: false, notices: ['Google refused the index checks (URL Inspection). Set the service account to Full.'] }))
    render(await AdminSeoPage({ searchParams: Promise.resolve({}) }))
    expect(screen.getByText(/migration 0120\) is not applied yet/)).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('Set the service account to Full')
    expect(screen.getByText('Shown in Google Jobs')).toBeVisible()
    expect(screen.getByText('Google Jobs list')).toBeVisible()
  })

  it('shows each day’s number on hover and focus, and as a table', async () => {
    render(await AdminSeoPage({ searchParams: Promise.resolve({}) }))
    const days = screen.getByRole('list', { name: 'Visitors per day' })
    const first = within(days).getAllByRole('button')[0]!
    expect(first.getAttribute('aria-label')).toMatch(/^12 Nov: [\d,]+ visitors$/)
    fireEvent.focus(first)
    expect(screen.getByRole('status')).toHaveTextContent(/visitors · 12 Nov/)
    expect(screen.getAllByText('Show as a table')).toHaveLength(2)
  })
})

describe('Admin › SEO labels', () => {
  it('names countries and Google Jobs answers in plain words', async () => {
    render(await AdminSeoPage({ searchParams: Promise.resolve({}) }))
    expect(within(screen.getByRole('heading', { name: 'Searchers’ countries' }).parentElement!).getByText('India')).toBeVisible()
    expect(screen.getByText('Accepted with warnings, 1 problem')).toBeVisible()
  })
})

describe('Admin › SEO › Google connection (SEO round 1, item 10 fallback)', () => {
  it('offers Connect Google account when nothing is connected', async () => {
    render(await AdminSeoPage({ searchParams: Promise.resolve({}) }))
    const panel = screen.getByRole('region', { name: 'Google connection' })
    expect(within(panel).getByText('Service account only')).toBeTruthy()
    expect(within(panel).getByRole('link', { name: 'Connect Google account' }).getAttribute('href')).toBe('/api/admin/seo/google/start')
    expect(within(panel).queryByRole('button', { name: 'Disconnect' })).toBeNull()
  })

  it('shows who connected it and when, offers Disconnect, and never shows a token', async () => {
    mocks.google.mockResolvedValue({
      configured: true,
      tableReady: true,
      connection: { property: 'sc-domain:example.com', permissionLevel: 'siteOwner', connectedByName: 'Admin One', connectedAt: '2026-12-09T06:30:00.000Z', lastUsedAt: null, lastError: null },
    })
    const { container } = render(await AdminSeoPage({ searchParams: Promise.resolve({ google: 'connected' }) }))
    const panel = screen.getByRole('region', { name: 'Google connection' })
    expect(within(panel).getByText('Google account connected', { selector: 'span' })).toBeTruthy()
    expect(within(panel).getByText('Owner')).toBeTruthy()
    expect(within(panel).getByText(/by Admin One/)).toBeTruthy()
    expect(within(panel).getByRole('status').textContent).toContain('Google account connected.')
    expect(within(panel).getByRole('button', { name: 'Disconnect' })).toBeTruthy()
    expect(within(panel).getByRole('link', { name: 'Connect a different Google account' })).toBeTruthy()
    expect(container.innerHTML).not.toMatch(/sealed|refresh_token|g1\./)
  })

  it('explains why Connect is off before migration 0122 or before the server is set up', async () => {
    mocks.google.mockResolvedValue({ configured: true, tableReady: false, connection: null })
    render(await AdminSeoPage({ searchParams: Promise.resolve({}) }))
    expect(screen.getByText(/migration 0122\) is not applied yet/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Connect Google account' }) as HTMLButtonElement).disabled).toBe(true)
    cleanup()
    mocks.google.mockResolvedValue({ configured: false, tableReady: true, connection: null })
    render(await AdminSeoPage({ searchParams: Promise.resolve({ google: 'no_access' }) }))
    expect(screen.getByText(/sign-in client is not set up on the server yet, so/)).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('cannot see the Search Console property')
  })
})

describe('Admin › SEO › live site (owner, 12 Dec)', () => {
  it('never labels anything "Sample data" when sections are empty, and says what happens next', async () => {
    mocks.load.mockResolvedValue(dashboard({
      search: { data: emptySearchReport('2026-11-10', '2026-12-07'), sample: false, empty: true },
      indexing: { data: emptyIndexingReport(), sample: false, empty: true },
      pageSpeed: { data: [], sample: false, empty: true },
      sync: [{ kind: 'pagespeed', lastRunAt: '2026-12-12T01:00:00.000Z', lastOkAt: '2026-12-12T01:00:00.000Z', lastError: null }],
    }))
    render(await AdminSeoPage({ searchParams: Promise.resolve({}) }))
    expect(screen.queryByText('Sample data')).toBeNull()
    const section = (name: string) => screen.getByRole('heading', { name }).closest('section')!
    expect(within(section('Google search')).getByRole('status')).toHaveTextContent('No Google search numbers yet. They appear after the first refresh')
    expect(within(section('Google index')).getByRole('status')).toHaveTextContent('No index checks yet.')
    expect(within(section('Page speed')).getByRole('status')).toHaveTextContent('Google returned no page speed results yet.')
  })

  it('shows when each Google refresh ran, offers Refresh now, and names the properties read', async () => {
    mocks.load.mockResolvedValue(dashboard({
      sync: [
        { kind: 'search', lastRunAt: '2026-12-12T01:00:00.000Z', lastOkAt: '2026-12-12T01:00:00.000Z', lastError: null },
        { kind: 'inspection', lastRunAt: '2026-12-12T01:00:00.000Z', lastOkAt: null, lastError: 'google_url_inspection_403' },
      ],
      searchProperties: { main: 'sc-domain:example.net', previous: ['sc-domain:example.in'] },
    }))
    render(await AdminSeoPage({ searchParams: Promise.resolve({}) }))
    const panel = screen.getByRole('heading', { name: 'Google refreshes' }).closest('div')!.parentElement!
    expect(within(panel).getByRole('button', { name: 'Refresh now' })).toBeVisible()
    const items = within(panel).getAllByRole('listitem').map((item) => item.textContent)
    expect(items[0]).toContain('Search numbers (daily)Worked')
    expect(items[1]).toContain('Index checks (daily)Last run failed')
    expect(items[2]).toContain('Page speed (weekly)Not run yet')
    expect(panel).toHaveTextContent('sc-domain:example.net, plus sc-domain:example.in (the old address')
  })
})
