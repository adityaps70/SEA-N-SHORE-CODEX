import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  visitsReport: vi.fn(),
  searchReport: vi.fn(),
  indexingReport: vi.fn(),
  pageSpeedLatest: vi.fn(),
  syncStates: vi.fn(),
}))

vi.mock('@/features/site-visits/repository', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/site-visits/repository')>(),
  siteVisitsRepository: { report: mocks.visitsReport },
}))
vi.mock('./repository', async (importOriginal) => ({
  ...await importOriginal<typeof import('./repository')>(),
  seoDashboardRepository: { searchReport: mocks.searchReport, indexingReport: mocks.indexingReport, pageSpeedLatest: mocks.pageSpeedLatest, syncStates: mocks.syncStates },
}))

import { SiteVisitsUnavailableError } from '@/features/site-visits/repository'
import { loadSeoDashboard, parseRange, syncNotices } from './dashboard'
import { SeoTablesUnavailableError } from './repository'

const NOW = new Date('2026-12-09T06:00:00.000Z')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.visitsReport.mockResolvedValue({ from: '', to: '', totals: { visitors: 3, views: 5, signedOutVisitors: 2 }, days: [], pages: [], sources: [], countries: [], devices: [] })
  mocks.searchReport.mockResolvedValue(null)
  mocks.indexingReport.mockResolvedValue(null)
  mocks.pageSpeedLatest.mockResolvedValue([])
  mocks.syncStates.mockResolvedValue([])
})

describe('Admin › SEO data (SEO round 1, item 10)', () => {
  it('shows real visits and sample Google data until Google has sent some', async () => {
    const dashboard = await loadSeoDashboard({ range: 7, signedOutOnly: true, now: NOW })
    expect(mocks.visitsReport).toHaveBeenCalledWith('2026-12-03', '2026-12-09', { signedOutOnly: true })
    expect(mocks.searchReport).toHaveBeenCalledWith('2026-12-01', '2026-12-07')
    expect(dashboard.visits).toMatchObject({ sample: false, data: { totals: { visitors: 3 } } })
    expect(dashboard.search.sample).toBe(true)
    expect(dashboard.search.data.days).toHaveLength(7)
    expect(dashboard.indexing.sample).toBe(true)
    expect(dashboard.pageSpeed.sample).toBe(true)
    expect(dashboard.tablesReady).toBe(true)
  })

  it('shows sample data everywhere before the migration, and says so', async () => {
    mocks.visitsReport.mockRejectedValue(new SiteVisitsUnavailableError())
    mocks.searchReport.mockRejectedValue(new SeoTablesUnavailableError())
    mocks.syncStates.mockRejectedValue(new SeoTablesUnavailableError())
    const dashboard = await loadSeoDashboard({ range: 28, signedOutOnly: false, now: NOW })
    expect(dashboard.tablesReady).toBe(false)
    expect(dashboard.visits.sample).toBe(true)
    expect(dashboard.visits.data.days).toHaveLength(28)
  })

  it('passes other database errors on', async () => {
    mocks.searchReport.mockRejectedValue(new Error('db down'))
    await expect(loadSeoDashboard({ range: 28, signedOutOnly: false, now: NOW })).rejects.toThrow('db down')
  })

  it('tells the owner when URL Inspection needs Full permission', () => {
    expect(syncNotices([{ kind: 'inspection', lastRunAt: null, lastOkAt: null, lastError: 'google_url_inspection_403' }])[0]).toMatch(/set the service account to Full/)
    expect(syncNotices([{ kind: 'search', lastRunAt: null, lastOkAt: null, lastError: 'google_token_400' }])[0]).toMatch(/did not accept the service account key/)
    expect(syncNotices([{ kind: 'search', lastRunAt: null, lastOkAt: null, lastError: null }])).toEqual([])
  })

  it('accepts only the offered periods', () => {
    expect(parseRange('90')).toBe(90)
    expect(parseRange('5')).toBe(28)
    expect(parseRange(undefined)).toBe(28)
  })
})
