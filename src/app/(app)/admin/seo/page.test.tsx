import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ load: vi.fn(), access: vi.fn(async () => ({ kind: 'platform', user: { id: 'admin-1' } })) }))

vi.mock('@/features/admin/admin-access', () => ({ requireAdminAccess: mocks.access }))
vi.mock('@/features/seo-dashboard/dashboard', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/seo-dashboard/dashboard')>(),
  loadSeoDashboard: mocks.load,
}))

import { sampleIndexingReport, samplePageSpeed, sampleSearchReport, sampleVisitReport } from '@/features/seo-dashboard/sample-data'
import AdminSeoPage from './page'

function dashboard(overrides: Record<string, unknown> = {}) {
  return {
    range: 28,
    signedOutOnly: false,
    visits: { data: sampleVisitReport('2026-11-12', '2026-12-09'), sample: false },
    search: { data: sampleSearchReport('2026-11-10', '2026-12-07'), sample: true },
    indexing: { data: sampleIndexingReport(), sample: true },
    pageSpeed: { data: samplePageSpeed(), sample: true },
    sync: [],
    notices: [],
    tablesReady: true,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.load.mockResolvedValue(dashboard())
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
