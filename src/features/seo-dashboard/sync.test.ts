import { describe, expect, it, vi } from 'vitest'
import { GoogleApiError } from './google-client'
import { SeoTablesUnavailableError } from './repository'
import { inspectionFrom, runSeoSyncIfDue } from './sync'

const NOW = Date.parse('2026-12-09T06:00:00.000Z')
const CONFIG = { account: { clientEmail: 'x', privateKey: 'y', tokenUri: 'https://oauth2.googleapis.com/token' }, property: 'sc-domain:example.com', pageSpeedKey: null }

function repository(states: Array<{ kind: 'search' | 'inspection' | 'pagespeed'; lastRunAt: string | null }> = []) {
  return {
    syncStates: vi.fn(async () => states.map((state) => ({ ...state, lastOkAt: null, lastError: null }))),
    recordSync: vi.fn(async () => undefined),
    saveSearchRows: vi.fn(async (rows: unknown[]) => rows.length),
    addressesToInspect: vi.fn(async (addresses: readonly string[]) => [...addresses]),
    saveInspection: vi.fn(async () => undefined),
    savePageSpeed: vi.fn(async () => undefined),
  }
}

function client() {
  return {
    accessToken: vi.fn(),
    searchAnalytics: vi.fn(async (_property: string, request: { dimensions: string[] }) => (request.dimensions.length === 1
      ? [{ keys: ['2026-12-07'], clicks: 4, impressions: 90, position: 8.4 }]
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
    expect(google.searchAnalytics).toHaveBeenCalledTimes(6)
    expect(google.searchAnalytics.mock.calls[0]![1]).toMatchObject({ startDate: '2026-11-29', endDate: '2026-12-08', dimensions: ['date'] })
    const rows = repo.saveSearchRows.mock.calls[0]![0] as Array<{ dimension: string; key: string }>
    expect(rows.map((row) => row.dimension)).toEqual(['total', 'page', 'query', 'appearance', 'country', 'device'])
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
