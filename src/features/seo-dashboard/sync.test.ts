import { describe, expect, it, vi } from 'vitest'
import { GoogleApiError } from './google-client'
import { SeoTablesUnavailableError } from './repository'
import { combineSearchRows, inspectionFrom, movedPageKey, runSeoSyncIfDue, SEARCH_HISTORY_DAYS } from './sync'

const NOW = Date.parse('2026-12-09T06:00:00.000Z')
const CONFIG = { account: { clientEmail: 'x', privateKey: 'y', tokenUri: 'https://oauth2.googleapis.com/token' }, property: 'sc-domain:example.com', pageSpeedKey: null }

function repository(states: Array<{ kind: 'search' | 'inspection' | 'pagespeed'; lastRunAt: string | null; lastError?: string | null }> = []) {
  return {
    syncStates: vi.fn(async () => states.map((state) => ({ lastOkAt: null, lastError: null, ...state }))),
    recordSync: vi.fn(async () => undefined),
    saveSearchRows: vi.fn(async (rows: unknown[]) => rows.length),
    earliestSearchDay: vi.fn(async (): Promise<string | null> => '2026-06-01'),
    addressesToInspect: vi.fn(async (addresses: readonly string[]) => [...addresses]),
    saveInspection: vi.fn(async () => undefined),
    savePageSpeed: vi.fn(async () => undefined),
  }
}

function client() {
  return {
    accessToken: vi.fn(),
    searchAnalytics: vi.fn(async (_property: string, request: { dimensions: string[]; dimensionFilterGroups?: unknown[] }) => (
      request.dimensions[0] === 'searchAppearance' ? [{ keys: ['JOB_LISTING'], clicks: 2, impressions: 40, position: 5 }]
        : request.dimensions.length === 1 ? [{ keys: ['2026-12-07'], clicks: request.dimensionFilterGroups ? 2 : 4, impressions: request.dimensionFilterGroups ? 40 : 90, position: 8.4 }]
          : [{ keys: ['2026-12-07', request.dimensions[1] === 'country' ? 'ind' : 'value'], clicks: 1, impressions: 10, position: 3 }])),
    inspectUrl: vi.fn(async () => ({ inspectionResult: { indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed' } } })),
  }
}

type Repo = Parameters<typeof runSeoSyncIfDue>[0]['repository']
type Client = Parameters<typeof runSeoSyncIfDue>[0]['client']

const addresses = async () => ['https://example.com/jobs', 'https://example.com/learn']

describe('Google refresh (SEO round 1, item 10)', () => {
  it('does nothing until Google is connected, or before the tables exist', async () => {
    expect(await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: null })).toEqual({ ran: [], skipped: 'not_connected' })
    const missing = repository()
    missing.syncStates.mockRejectedValueOnce(new SeoTablesUnavailableError())
    expect(await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: CONFIG, repository: missing as unknown as Repo, client: client() as unknown as Client, now: NOW }))
      .toEqual({ ran: [], skipped: 'tables_missing' })
  })

  it('runs only what is due and saves search numbers by day, page, query, feature, country and device', async () => {
    const repo = repository([
      { kind: 'search', lastRunAt: '2026-12-08T00:00:00.000Z' },
      { kind: 'inspection', lastRunAt: '2026-12-09T05:00:00.000Z' },
      { kind: 'pagespeed', lastRunAt: '2026-12-08T00:00:00.000Z' },
    ])
    const google = client()
    const result = await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: CONFIG, repository: repo as unknown as Repo, client: google as unknown as Client, now: NOW })
    expect(result.ran).toEqual(['search'])
    expect(google.searchAnalytics).toHaveBeenCalledTimes(7)
    expect(google.searchAnalytics.mock.calls[0]![1]).toMatchObject({ startDate: '2026-11-29', endDate: '2026-12-08', dimensions: ['date'] })
    // Google cannot group searchAppearance with another dimension: it is read alone, then by day for each feature.
    const requests = google.searchAnalytics.mock.calls.map((call) => call[1])
    expect(requests.filter((request) => request.dimensions.includes('searchAppearance'))).toEqual([expect.objectContaining({ dimensions: ['searchAppearance'] })])
    expect(requests.find((request) => request.dimensionFilterGroups)).toMatchObject({
      dimensions: ['date'],
      dimensionFilterGroups: [{ filters: [{ dimension: 'searchAppearance', operator: 'equals', expression: 'JOB_LISTING' }] }],
    })
    const rows = repo.saveSearchRows.mock.calls[0]![0] as Array<{ dimension: string; key: string; clicks: number }>
    expect(rows.map((row) => row.dimension)).toEqual(['total', 'page', 'query', 'appearance', 'country', 'device'])
    expect(rows.find((row) => row.dimension === 'appearance')).toMatchObject({ key: 'JOB_LISTING', clicks: 2 })
    expect(rows.find((row) => row.dimension === 'country')?.key).toBe('IND')
    expect(repo.recordSync).toHaveBeenCalledWith('search', null)
  })

  it('stops the index checks when Google refuses them and says why', async () => {
    const repo = repository([{ kind: 'search', lastRunAt: new Date(NOW).toISOString() }, { kind: 'pagespeed', lastRunAt: new Date(NOW).toISOString() }])
    const google = client()
    google.inspectUrl.mockRejectedValue(new GoogleApiError('url_inspection', 403, 'PERMISSION_DENIED'))
    await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: CONFIG, repository: repo as unknown as Repo, client: google as unknown as Client, now: NOW })
    expect(google.inspectUrl).toHaveBeenCalledTimes(1)
    expect(repo.saveInspection).not.toHaveBeenCalled()
    expect(repo.recordSync).toHaveBeenCalledWith('inspection', 'google_url_inspection_403')
  })

  it('keeps going past one page that fails, and saves it as failed', async () => {
    const repo = repository([{ kind: 'search', lastRunAt: new Date(NOW).toISOString() }, { kind: 'pagespeed', lastRunAt: new Date(NOW).toISOString() }])
    const google = client()
    google.inspectUrl.mockRejectedValueOnce(new GoogleApiError('url_inspection', 500, 'INTERNAL'))
    await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: CONFIG, repository: repo as unknown as Repo, client: google as unknown as Client, now: NOW })
    expect(repo.saveInspection).toHaveBeenCalledTimes(2)
    expect(repo.saveInspection).toHaveBeenNthCalledWith(1, expect.objectContaining({ url: 'https://example.com/jobs', error: 'google_url_inspection_500' }))
    expect(repo.recordSync).toHaveBeenCalledWith('inspection', null)
  })

  it('reads Google’s index answer and its Google Jobs check', () => {
    expect(inspectionFrom('https://example.com/jobs/1', {
      indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed', indexingState: 'INDEXING_ALLOWED', lastCrawlTime: '2026-12-05T10:00:00Z' },
      richResultsResult: { verdict: 'PARTIAL', detectedItems: [{ richResultType: 'Job posting', items: [{ issues: [{ severity: 'WARNING' }, { severity: 'WARNING' }] }] }] },
    })).toEqual({
      url: 'https://example.com/jobs/1', verdict: 'PASS', coverageState: 'Submitted and indexed', indexingState: 'INDEXING_ALLOWED', googleCanonical: null,
      lastCrawlAt: '2026-12-05T10:00:00Z', jobPostingVerdict: 'PARTIAL', jobPostingIssues: 2, error: null,
    })
    expect(inspectionFrom('https://example.com/', undefined)).toMatchObject({ verdict: null, jobPostingVerdict: null, jobPostingIssues: 0 })
  })
})

describe('domain move: the old address’s search numbers are added (12 Dec)', () => {
  const MOVED = { ...CONFIG, property: 'sc-domain:example.net', previousProperties: ['sc-domain:example.in'] }
  const fresh = () => repository([{ kind: 'inspection', lastRunAt: new Date(NOW).toISOString() }, { kind: 'pagespeed', lastRunAt: new Date(NOW).toISOString() }])

  function twoProperties(failOld?: GoogleApiError) {
    return {
      ...client(),
      searchAnalytics: vi.fn(async (property: string, request: { dimensions: string[]; dimensionFilterGroups?: unknown[] }) => {
        const old = property === 'sc-domain:example.in'
        if (old && failOld) throw failOld
        if (request.dimensions[0] === 'searchAppearance') return [{ keys: ['JOB_LISTING'], clicks: 1, impressions: 5, position: 3 }]
        if (request.dimensionFilterGroups) return [{ keys: ['2026-12-07'], clicks: 1, impressions: 5, position: 3 }]
        const second = request.dimensions[1]
        if (!second) return [{ keys: ['2026-12-07'], clicks: old ? 6 : 2, impressions: old ? 300 : 100, position: old ? 10 : 4 }]
        const key = second === 'page' ? (old ? 'https://www.example.in/jobs?page=2' : 'https://example.net/jobs?page=2') : second === 'country' ? 'ind' : 'maritime jobs'
        return [{ keys: ['2026-12-07', key], clicks: old ? 3 : 1, impressions: old ? 30 : 10, position: old ? 5 : 2 }]
      }),
    }
  }

  it('reads both properties and adds them up per day, with the old domain’s pages counted as the new domain’s', async () => {
    const repo = fresh()
    const google = twoProperties()
    await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: MOVED, repository: repo as unknown as Repo, client: google as unknown as Client, now: NOW })
    expect(google.searchAnalytics.mock.calls.map((call) => call[0])).toEqual([...Array(7).fill('sc-domain:example.net'), ...Array(7).fill('sc-domain:example.in')])
    const rows = repo.saveSearchRows.mock.calls[0]![0] as Array<{ dimension: string; key: string; clicks: number; impressions: number; position: number | null }>
    expect(rows.find((row) => row.dimension === 'total')).toMatchObject({ clicks: 8, impressions: 400, position: 8.5 })
    expect(rows.filter((row) => row.dimension === 'page')).toEqual([
      expect.objectContaining({ key: 'https://example.net/jobs?page=2', clicks: 4, impressions: 40, position: 4.25 }),
    ])
    expect(rows.find((row) => row.dimension === 'country')).toMatchObject({ key: 'IND', clicks: 4 })
    expect(repo.recordSync).toHaveBeenCalledWith('search', null)
  })

  it('still saves the main numbers when the old property is refused, and says so', async () => {
    const repo = fresh()
    const google = twoProperties(new GoogleApiError('search_analytics', 403, 'PERMISSION_DENIED'))
    await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: MOVED, repository: repo as unknown as Repo, client: google as unknown as Client, now: NOW })
    const rows = repo.saveSearchRows.mock.calls[0]![0] as Array<{ dimension: string; clicks: number }>
    expect(rows.find((row) => row.dimension === 'total')?.clicks).toBe(2)
    expect(repo.recordSync).toHaveBeenCalledWith('search', 'google_search_analytics_403@previous')
  })

  it('fetches about six months, in 10-day steps, when the saved numbers do not reach back a month', async () => {
    const repo = fresh()
    repo.earliestSearchDay.mockResolvedValueOnce(null)
    const google = client()
    await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: CONFIG, repository: repo as unknown as Repo, client: google as unknown as Client, now: NOW })
    const windows = google.searchAnalytics.mock.calls.filter((call) => call[1].dimensions.join() === 'date' && !call[1].dimensionFilterGroups).map((call) => call[1] as unknown as { startDate: string; endDate: string })
    expect(windows).toHaveLength(Math.ceil(SEARCH_HISTORY_DAYS / 10))
    expect(windows[0]).toMatchObject({ startDate: '2026-11-29', endDate: '2026-12-08' })
    expect(windows.at(-1)).toMatchObject({ startDate: '2026-06-10', endDate: '2026-06-11' })
    // Windows touch but never overlap, so no day is counted twice.
    for (let index = 1; index < windows.length; index += 1) {
      expect(Date.parse(windows[index - 1]!.startDate) - Date.parse(windows[index]!.endDate)).toBe(86_400_000)
    }
    // Once the history is there (a month back), a refresh reads the last 10 days only.
    const again = fresh()
    again.earliestSearchDay.mockResolvedValueOnce('2026-11-01')
    const second = client()
    await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: CONFIG, repository: again as unknown as Repo, client: second as unknown as Client, now: NOW })
    expect(second.searchAnalytics).toHaveBeenCalledTimes(7)
  })

  it('rewrites only the old domain’s page addresses, and weights position by how often a result was shown', () => {
    expect(movedPageKey('https://example.in/a?b=1', 'example.in', 'https://example.net')).toBe('https://example.net/a?b=1')
    expect(movedPageKey('https://mail.example.in/a', 'example.in', 'https://example.net')).toBe('https://mail.example.in/a')
    expect(movedPageKey('not a url', 'example.in', 'https://example.net')).toBe('not a url')
    expect(combineSearchRows([
      { day: '2026-12-07', dimension: 'query', key: 'q', clicks: 1, impressions: 90, position: 2 },
      { day: '2026-12-07', dimension: 'query', key: 'q', clicks: 0, impressions: 10, position: 12 },
      { day: '2026-12-07', dimension: 'query', key: 'other', clicks: 0, impressions: 5, position: null },
    ])).toEqual([
      { day: '2026-12-07', dimension: 'query', key: 'q', clicks: 1, impressions: 100, position: 3 },
      { day: '2026-12-07', dimension: 'query', key: 'other', clicks: 0, impressions: 5, position: null },
    ])
  })
})

describe('retries', () => {
  it('retries a failed weekly page speed run the next day, and a good one only after a week', async () => {
    const dayAgo = new Date(NOW - 21 * 60 * 60 * 1000).toISOString()
    const recent = new Date(NOW).toISOString()
    const failed = repository([{ kind: 'search', lastRunAt: recent }, { kind: 'inspection', lastRunAt: recent }, { kind: 'pagespeed', lastRunAt: dayAgo, lastError: 'google_pagespeed_429' }])
    const fetchOk = vi.fn(async () => new Response(JSON.stringify({ lighthouseResult: { categories: { performance: { score: 0.9 } } } }), { status: 200 }))
    expect((await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: CONFIG, repository: failed as unknown as Repo, client: client() as unknown as Client, now: NOW, fetch: fetchOk as unknown as typeof fetch })).ran).toEqual(['pagespeed'])
    const worked = repository([{ kind: 'search', lastRunAt: recent }, { kind: 'inspection', lastRunAt: recent }, { kind: 'pagespeed', lastRunAt: dayAgo }])
    expect((await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: CONFIG, repository: worked as unknown as Repo, client: client() as unknown as Client, now: NOW })).ran).toEqual([])
  })
})

describe('each search query stands alone (12 Dec: one 400 failed the whole refresh)', () => {
  const fresh = () => repository([{ kind: 'inspection', lastRunAt: new Date(NOW).toISOString() }, { kind: 'pagespeed', lastRunAt: new Date(NOW).toISOString() }])

  it('saves the other queries when one gets a 400, and records which part failed', async () => {
    const repo = fresh()
    const google = client()
    const answer = google.searchAnalytics.getMockImplementation()!
    google.searchAnalytics.mockImplementation(async (property, request) => {
      if (request.dimensions.includes('country')) throw new GoogleApiError('search_analytics', 400, 'INVALID_ARGUMENT')
      return answer(property, request)
    })
    await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: CONFIG, repository: repo as unknown as Repo, client: google as unknown as Client, now: NOW })
    const rows = repo.saveSearchRows.mock.calls[0]![0] as Array<{ dimension: string }>
    expect(rows.map((row) => row.dimension)).toEqual(['total', 'page', 'query', 'appearance', 'device'])
    expect(repo.recordSync).toHaveBeenCalledWith('search', 'google_search_analytics_400@partial:country')
  })

  it('skips a failed query for the rest of a backfill instead of asking Google again for every window', async () => {
    const repo = fresh()
    repo.earliestSearchDay.mockResolvedValueOnce(null)
    const google = client()
    const answer = google.searchAnalytics.getMockImplementation()!
    google.searchAnalytics.mockImplementation(async (property, request) => {
      if (request.dimensions[0] === 'searchAppearance') throw new GoogleApiError('search_analytics', 400, 'INVALID_ARGUMENT')
      return answer(property, request)
    })
    await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: CONFIG, repository: repo as unknown as Repo, client: google as unknown as Client, now: NOW })
    expect(google.searchAnalytics.mock.calls.filter((call) => call[1].dimensions[0] === 'searchAppearance')).toHaveLength(1)
    expect(google.searchAnalytics.mock.calls.filter((call) => call[1].dimensions.join() === 'date,device')).toHaveLength(Math.ceil(SEARCH_HISTORY_DAYS / 10))
    expect(repo.recordSync).toHaveBeenCalledWith('search', 'google_search_analytics_400@partial:appearance')
  })

  it('reports a plain failure when every query fails (e.g. no access to the property)', async () => {
    const repo = fresh()
    const google = client()
    google.searchAnalytics.mockRejectedValue(new GoogleApiError('search_analytics', 403, 'PERMISSION_DENIED'))
    await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config: CONFIG, repository: repo as unknown as Repo, client: google as unknown as Client, now: NOW })
    expect(repo.recordSync).toHaveBeenCalledWith('search', 'google_search_analytics_403')
  })
})
