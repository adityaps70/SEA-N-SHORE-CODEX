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
import { loadSeoDashboard, parseRange, refreshRows, syncNotices } from './dashboard'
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

describe('Admin › SEO on the live site (owner, 12 Dec)', () => {
  it('never shows sample data in production: sections with no numbers are empty instead', async () => {
    const dashboard = await loadSeoDashboard({ range: 7, signedOutOnly: false, now: NOW, sampleAllowed: false })
    for (const section of [dashboard.search, dashboard.indexing, dashboard.pageSpeed]) expect(section).toMatchObject({ sample: false, empty: true })
    expect(dashboard.search.data.totals).toEqual({ clicks: 0, impressions: 0, ctr: 0, position: null })
    expect(dashboard.search.data.days.map((day) => day.day)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07'])
    expect(dashboard.pageSpeed.data).toEqual([])
    expect(dashboard.visits).toMatchObject({ sample: false, empty: false })
    // Even before the migration.
    mocks.searchReport.mockRejectedValueOnce(new SeoTablesUnavailableError())
    const early = await loadSeoDashboard({ range: 7, signedOutOnly: false, now: NOW, sampleAllowed: false })
    expect(early.search).toMatchObject({ sample: false, empty: true })
    expect(early.tablesReady).toBe(false)
  })

  it('shows real numbers as soon as there are some', async () => {
    mocks.searchReport.mockResolvedValueOnce({ totals: { clicks: 1, impressions: 9, ctr: 0.1, position: 4 }, previous: { clicks: 0, impressions: 0, ctr: 0, position: null }, days: [{ day: '2026-12-07', clicks: 1, impressions: 9 }], queries: [], pages: [], appearances: [], countries: [] })
    const dashboard = await loadSeoDashboard({ range: 7, signedOutOnly: false, now: NOW, sampleAllowed: false })
    expect(dashboard.search).toMatchObject({ sample: false, empty: false, data: { totals: { clicks: 1 } } })
  })

  it('explains a refused old address without hiding the main numbers', () => {
    expect(syncNotices([{ kind: 'search', lastRunAt: 'x', lastOkAt: 'x', lastError: 'google_search_analytics_403@previous@connected' }]))
      .toEqual(['Google refused the search numbers of the old address, so they are left out. The Google account used needs access to that Search Console property too.'])
    expect(syncNotices([{ kind: 'search', lastRunAt: 'x', lastOkAt: 'x', lastError: 'google_search_analytics_500@previous' }])[0]).toMatch(/could not be read \(google_search_analytics_500\)/)
  })

  it('lists each refresh: not run yet, requested, worked or failed', () => {
    const rows = refreshRows([
      { kind: 'search', lastRunAt: '2026-12-12T01:00:00.000Z', lastOkAt: '2026-12-12T01:00:00.000Z', lastError: 'google_search_analytics_403@previous' },
      { kind: 'inspection', lastRunAt: null, lastOkAt: '2026-12-11T01:00:00.000Z', lastError: null },
    ])
    expect(rows.map((row) => [row.kind, row.every, row.failed, row.requested, Boolean(row.lastRunAt)])).toEqual([
      ['search', 'daily', false, false, true],
      ['inspection', 'daily', false, true, false],
      ['pagespeed', 'weekly', false, false, false],
    ])
  })
})

describe('partly failed search refresh (12 Dec)', () => {
  it('names the parts that failed, keeps the refresh as worked, and marks it "partly worked"', () => {
    expect(syncNotices([{ kind: 'search', lastRunAt: 'x', lastOkAt: 'x', lastError: 'google_search_analytics_400@partial:appearance,previous@connected' }]))
      .toEqual(['Some search numbers could not be read from Google (search features, the old address: google_search_analytics_400). The rest were saved; it tries again at the next refresh.'])
    const [search] = refreshRows([{ kind: 'search', lastRunAt: '2026-12-12T13:50:00.000Z', lastOkAt: '2026-12-12T13:50:00.000Z', lastError: 'google_search_analytics_400@partial:country' }])
    expect(search).toMatchObject({ failed: false, partial: true })
  })
})
