import { createGoogleClient, GoogleApiError, runPageSpeed, type UrlInspectionResult } from './google-client'
import { googleSeoConfig, type GoogleSeoConfig } from './google-config'
import { seoDashboardRepository, SeoTablesUnavailableError, type SearchDimension, type SearchRow, type SeoSyncKind, type UrlInspection } from './repository'

/**
 * SEO round 1 (10): the worker's Google refresh, once a day (search numbers and index status) and once a week (page
 * speed). It stops quietly when Google is not connected yet or the tables are missing. Errors are kept as short
 * codes for the dashboard ("google_url_inspection_403"), never Google's own message.
 */
export const SEO_SYNC_CHECK_MS = 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const SEARCH_EVERY_MS = 20 * 60 * 60 * 1000
const INSPECTION_EVERY_MS = 20 * 60 * 60 * 1000
const PAGESPEED_EVERY_MS = 6.5 * DAY_MS
/** Search Console allows 2,000 inspections a day per property; this leaves room for checks by hand. */
export const INSPECTIONS_PER_DAY = 300
/** Days refreshed each run: Google's numbers for the last few days keep changing until they are final. */
const SEARCH_WINDOW_DAYS = 10

type Repository = typeof seoDashboardRepository
type Client = ReturnType<typeof createGoogleClient>

const SEARCH_QUERIES: Array<{ dimension: SearchDimension; dimensions: string[]; rowLimit: number }> = [
  { dimension: 'total', dimensions: ['date'], rowLimit: 100 },
  { dimension: 'page', dimensions: ['date', 'page'], rowLimit: 5000 },
  { dimension: 'query', dimensions: ['date', 'query'], rowLimit: 5000 },
  { dimension: 'appearance', dimensions: ['date', 'searchAppearance'], rowLimit: 1000 },
  { dimension: 'country', dimensions: ['date', 'country'], rowLimit: 2000 },
  { dimension: 'device', dimensions: ['date', 'device'], rowLimit: 100 },
]

function dateOnly(time: number) {
  return new Date(time).toISOString().slice(0, 10)
}

function errorCode(error: unknown) {
  if (error instanceof GoogleApiError) return `google_${error.api}_${error.status}`
  return (error as { code?: string } | null)?.code ? `db_${(error as { code: string }).code}` : 'unknown_error'
}

export async function syncSearch(input: { client: Client; property: string; repository: Repository; now: number }) {
  const startDate = dateOnly(input.now - SEARCH_WINDOW_DAYS * DAY_MS)
  const endDate = dateOnly(input.now - DAY_MS)
  const rows: SearchRow[] = []
  for (const request of SEARCH_QUERIES) {
    const results = await input.client.searchAnalytics(input.property, { startDate, endDate, dimensions: request.dimensions, rowLimit: request.rowLimit })
    for (const result of results) {
      const [day, key = ''] = result.keys ?? []
      if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
      rows.push({
        day,
        dimension: request.dimension,
        key: request.dimension === 'country' ? key.toUpperCase() : key,
        clicks: result.clicks ?? 0,
        impressions: result.impressions ?? 0,
        position: typeof result.position === 'number' ? result.position : null,
      })
    }
  }
  return input.repository.saveSearchRows(rows)
}

export function inspectionFrom(url: string, result: UrlInspectionResult | undefined): UrlInspection {
  const index = result?.indexStatusResult
  const jobs = result?.richResultsResult?.detectedItems?.find((item) => /job/i.test(item.richResultType ?? ''))
  const issues = jobs?.items?.reduce((sum, item) => sum + (item.issues?.length ?? 0), 0) ?? 0
  return {
    url,
    verdict: index?.verdict ?? null,
    coverageState: index?.coverageState?.slice(0, 200) ?? null,
    indexingState: index?.indexingState ?? null,
    googleCanonical: index?.googleCanonical ?? null,
    lastCrawlAt: index?.lastCrawlTime ?? null,
    jobPostingVerdict: jobs ? result?.richResultsResult?.verdict ?? null : null,
    jobPostingIssues: issues,
    error: null,
  }
}

export async function syncInspections(input: { client: Client; property: string; repository: Repository; addresses: readonly string[]; limit?: number }) {
  const next = await input.repository.addressesToInspect(input.addresses, input.limit ?? INSPECTIONS_PER_DAY)
  let inspected = 0
  for (const url of next) {
    try {
      const response = await input.client.inspectUrl(input.property, url)
      await input.repository.saveInspection(inspectionFrom(url, response.inspectionResult))
      inspected += 1
    } catch (error) {
      // Refused (no access or Restricted permission) or out of quota: stop and report; the rest wait for tomorrow.
      if (error instanceof GoogleApiError && (error.refused || error.status === 429)) throw error
      await input.repository.saveInspection({ ...inspectionFrom(url, undefined), error: errorCode(error) })
    }
  }
  return inspected
}

export async function syncPageSpeed(input: { addresses: readonly string[]; key: string | null; repository: Repository; now: number; fetch?: typeof fetch }) {
  let saved = 0
  for (const url of input.addresses) {
    for (const strategy of ['mobile', 'desktop'] as const) {
      const result = await runPageSpeed({ url, strategy, key: input.key, fetch: input.fetch })
      await input.repository.savePageSpeed({ url, strategy, checkedOn: dateOnly(input.now), ...result })
      saved += 1
    }
  }
  return saved
}

/** Runs whichever refreshes are due. `addresses` lists the site's public addresses (the sitemap). */
export async function runSeoSyncIfDue(input: {
  addresses: () => Promise<string[]>
  pageSpeedAddresses: () => Promise<string[]>
  config?: GoogleSeoConfig | null
  repository?: Repository
  client?: Client
  now?: number
  fetch?: typeof fetch
}) {
  const config = input.config === undefined ? googleSeoConfig() : input.config
  if (!config) return { ran: [] as SeoSyncKind[], skipped: 'not_connected' as const }
  const repository = input.repository ?? seoDashboardRepository
  const now = input.now ?? Date.now()
  const client = input.client ?? createGoogleClient({ account: config.account, fetch: input.fetch })
  let states: Map<SeoSyncKind, { lastRunAt: string | null }>
  try {
    states = new Map((await repository.syncStates()).map((state) => [state.kind, state]))
  } catch (error) {
    if (error instanceof SeoTablesUnavailableError) return { ran: [] as SeoSyncKind[], skipped: 'tables_missing' as const }
    throw error
  }
  const due = (kind: SeoSyncKind, every: number) => {
    const last = states.get(kind)?.lastRunAt
    return !last || now - Date.parse(last) >= every
  }

  const ran: SeoSyncKind[] = []
  const attempt = async (kind: SeoSyncKind, work: () => Promise<unknown>) => {
    ran.push(kind)
    try {
      await work()
      await repository.recordSync(kind, null)
    } catch (error) {
      await repository.recordSync(kind, errorCode(error)).catch(() => undefined)
    }
  }

  if (due('search', SEARCH_EVERY_MS)) await attempt('search', () => syncSearch({ client, property: config.property, repository, now }))
  if (due('inspection', INSPECTION_EVERY_MS)) {
    await attempt('inspection', async () => syncInspections({ client, property: config.property, repository, addresses: await input.addresses() }))
  }
  if (due('pagespeed', PAGESPEED_EVERY_MS)) {
    await attempt('pagespeed', async () => syncPageSpeed({ addresses: await input.pageSpeedAddresses(), key: config.pageSpeedKey, repository, now, fetch: input.fetch }))
  }
  return { ran, skipped: null }
}
