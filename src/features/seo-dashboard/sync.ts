import {
  createGoogleClient, GoogleApiError, refreshingSource, runPageSpeed, serviceAccountSource, type TokenSource, type UrlInspectionResult,
} from './google-client'
import { googleSeoConfig, PARTIAL_SEARCH_MARK, partlyWorked, PREVIOUS_PROPERTY_SUFFIX, propertyHost, type GoogleSeoConfig } from './google-config'
import { CONNECTED_SUFFIX, googleOAuthConfig, refreshAccessToken, unsealRefreshToken, type GoogleOAuthConfig } from './google-connection'
import { seoDashboardRepository, SeoTablesUnavailableError, type SearchDimension, type SearchRow, type SeoSyncKind, type UrlInspection } from './repository'

/**
 * SEO round 1 (10): the worker's Google refresh, once a day (search numbers and index status) and once a week (page
 * speed). It stops quietly when Google is not connected yet or the tables are missing. Errors are kept as short
 * codes for the dashboard ("google_url_inspection_403"), never Google's own message.
 */
/** How often the worker checks what is due (one small query); "Refresh now" waits at most this long. */
export const SEO_SYNC_CHECK_MS = 10 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const SEARCH_EVERY_MS = 20 * 60 * 60 * 1000
const INSPECTION_EVERY_MS = 20 * 60 * 60 * 1000
const PAGESPEED_EVERY_MS = 6.5 * DAY_MS
const RETRY_AFTER_FAILURE_MS = 20 * 60 * 60 * 1000
/** Search Console allows 2,000 inspections a day per property; this leaves room for checks by hand. */
export const INSPECTIONS_PER_DAY = 300
/** Days refreshed each run: Google's numbers for the last few days keep changing until they are final. */
const SEARCH_WINDOW_DAYS = 10
/**
 * History: the dashboard compares up to 90 days with the 90 before. When the saved numbers do not reach back a month
 * (the first refresh, or after the site moved address), a refresh fetches this many days, in steps of the window.
 */
export const SEARCH_HISTORY_DAYS = 182
const HISTORY_MISSING_DAYS = 30

type Repository = typeof seoDashboardRepository
type Client = ReturnType<typeof createGoogleClient>

/**
 * The search queries, each read on its own (one failing does not stop the others). Search features are special:
 * Google cannot group searchAppearance with any other dimension, so it is read alone for the window to list the
 * features, then once per feature, by day, with a filter on that feature (developers.google.com/webmaster-tools/v1/
 * how-tos/all-your-data).
 */
const SEARCH_QUERIES: Array<{ dimension: SearchDimension; dimensions: string[]; rowLimit: number }> = [
  { dimension: 'total', dimensions: ['date'], rowLimit: 100 },
  { dimension: 'page', dimensions: ['date', 'page'], rowLimit: 5000 },
  { dimension: 'query', dimensions: ['date', 'query'], rowLimit: 5000 },
  { dimension: 'appearance', dimensions: ['searchAppearance'], rowLimit: 50 },
  { dimension: 'country', dimensions: ['date', 'country'], rowLimit: 2000 },
  { dimension: 'device', dimensions: ['date', 'device'], rowLimit: 100 },
]
/** At most this many search features are read by day per window (Google lists about a dozen kinds). */
const APPEARANCE_TYPES_MAX = 20

function dateOnly(time: number) {
  return new Date(time).toISOString().slice(0, 10)
}

/** The main property's numbers were saved, but an earlier address's could not be read. */
export class PreviousPropertyError extends Error {
  constructor(readonly cause: unknown) {
    super('previous_property_failed')
  }
}

/** Some of the main property's search queries failed (`parts`); the others were saved. */
export class PartialSearchError extends Error {
  constructor(readonly cause: unknown, readonly parts: readonly string[]) {
    super('search_partly_failed')
  }
}

function errorCode(error: unknown): string {
  if (error instanceof PreviousPropertyError) return `${errorCode(error.cause)}${PREVIOUS_PROPERTY_SUFFIX}`
  if (error instanceof PartialSearchError) return `${errorCode(error.cause)}${PARTIAL_SEARCH_MARK}${error.parts.join(',')}`
  if (error instanceof GoogleApiError) return `google_${error.api}_${error.status}`
  return (error as { code?: string } | null)?.code ? `db_${(error as { code: string }).code}` : 'unknown_error'
}


/**
 * The Search Console credentials, in the order they are tried: the service account (when its key is set), then the
 * administrator's connected Google account (when connected and its sealed token opens with this server's key).
 */
async function searchConsoleSources(input: {
  config: GoogleSeoConfig
  oauth: GoogleOAuthConfig | null
  repository: Repository
  fetch?: typeof fetch
}): Promise<{ sources: TokenSource[]; connected: boolean }> {
  const sources: TokenSource[] = []
  if (input.config.account) sources.push(serviceAccountSource(input.config.account, { fetch: input.fetch }))
  if (!input.oauth) return { sources, connected: false }
  // Before migration 0122 (or on a read failure) there is simply no connected account.
  const connection = await input.repository.googleConnection().catch(() => null)
  if (!connection) return { sources, connected: false }
  const refreshToken = unsealRefreshToken(input.oauth.tokenKey, connection.sealedRefreshToken)
  if (!refreshToken) {
    // Sealed under another key (GOOGLE_SEO_TOKEN_KEY changed): the administrator connects again.
    await input.repository.recordGoogleConnectionUse('token_unreadable').catch(() => undefined)
    return { sources, connected: false }
  }
  const oauth = input.oauth
  sources.push(refreshingSource('connected_account', () => refreshAccessToken({ config: oauth, refreshToken, fetch: input.fetch })))
  return { sources, connected: true }
}

/** The site's address for a property: "sc-domain:example.com" → "https://example.com"; a URL property → its origin. */
function propertyOrigin(property: string) {
  if (property.startsWith('sc-domain:')) return `https://${propertyHost(property)}`
  try {
    return new URL(property).origin
  } catch {
    return null
  }
}

/** A page address on an earlier domain, rewritten to the main one, so both count as the same page. */
export function movedPageKey(key: string, fromHost: string, toOrigin: string) {
  try {
    const url = new URL(key)
    if (url.hostname.toLowerCase().replace(/^www\./, '') !== fromHost) return key
    return `${toOrigin}${url.pathname}${url.search}`
  } catch {
    return key
  }
}

/** Adds up rows for the same day, kind and key (from several properties); position is weighted by impressions. */
export function combineSearchRows(rows: readonly SearchRow[]): SearchRow[] {
  const combined = new Map<string, SearchRow & { weighted: number; weight: number }>()
  for (const row of rows) {
    const id = `${row.day}\u0000${row.dimension}\u0000${row.key}`
    const entry = combined.get(id) ?? { ...row, clicks: 0, impressions: 0, position: null, weighted: 0, weight: 0 }
    entry.clicks += row.clicks
    entry.impressions += row.impressions
    if (row.position !== null) {
      const weight = row.impressions > 0 ? row.impressions : 1
      entry.weighted += row.position * weight
      entry.weight += weight
    }
    combined.set(id, entry)
  }
  return [...combined.values()].map(({ weighted, weight, ...row }) => ({ ...row, position: weight > 0 ? weighted / weight : null }))
}

/** The date ranges to fetch: the last few days, or the whole history when the saved numbers do not reach back. */
async function searchWindows(repository: Repository, now: number) {
  const earliest = await repository.earliestSearchDay().catch(() => null)
  const historyMissing = !earliest || earliest > dateOnly(now - HISTORY_MISSING_DAYS * DAY_MS)
  const days = historyMissing ? SEARCH_HISTORY_DAYS : SEARCH_WINDOW_DAYS
  const windows: Array<{ startDate: string; endDate: string }> = []
  for (let back = 1; back <= days; back += SEARCH_WINDOW_DAYS) {
    const last = now - back * DAY_MS
    const first = now - Math.min(back + SEARCH_WINDOW_DAYS - 1, days) * DAY_MS
    windows.push({ startDate: dateOnly(first), endDate: dateOnly(last) })
  }
  return windows
}

type SearchWindow = { startDate: string; endDate: string }
type SearchResult = { keys?: string[]; clicks?: number; impressions?: number; position?: number }

function searchRow(dimension: SearchDimension, day: string | undefined, key: string, result: SearchResult): SearchRow | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  return {
    day,
    dimension,
    key,
    clicks: result.clicks ?? 0,
    impressions: result.impressions ?? 0,
    position: typeof result.position === 'number' ? result.position : null,
  }
}

/** One query for one window, as rows by day. */
async function queryRows(client: Client, property: string, window: SearchWindow, request: (typeof SEARCH_QUERIES)[number], pageKey: (key: string) => string) {
  const rows: SearchRow[] = []
  if (request.dimension === 'appearance') {
    const features = await client.searchAnalytics(property, { ...window, dimensions: request.dimensions, rowLimit: request.rowLimit })
    const types = [...new Set(features.map((result) => result.keys?.[0]).filter((type): type is string => Boolean(type)))].slice(0, APPEARANCE_TYPES_MAX)
    for (const type of types) {
      const days = await client.searchAnalytics(property, {
        ...window,
        dimensions: ['date'],
        rowLimit: 100,
        dimensionFilterGroups: [{ filters: [{ dimension: 'searchAppearance', operator: 'equals', expression: type }] }],
      })
      for (const result of days) {
        const row = searchRow('appearance', result.keys?.[0], type, result)
        if (row) rows.push(row)
      }
    }
    return rows
  }
  const results = await client.searchAnalytics(property, { ...window, dimensions: request.dimensions, rowLimit: request.rowLimit })
  for (const result of results) {
    const [day, key = ''] = result.keys ?? []
    const row = searchRow(request.dimension, day, request.dimension === 'country' ? key.toUpperCase() : request.dimension === 'page' ? pageKey(key) : key, result)
    if (row) rows.push(row)
  }
  return rows
}

/**
 * Every query for every window of one property. Each query stands alone: when one fails, its remaining windows are
 * skipped, the others carry on, and the failure is returned with the rows that worked.
 */
async function propertyRows(client: Client, property: string, windows: readonly SearchWindow[], pageKey: (key: string) => string) {
  const rows: SearchRow[] = []
  const failures: Array<{ part: SearchDimension; error: unknown }> = []
  for (const window of windows) {
    for (const request of SEARCH_QUERIES) {
      if (failures.some((failure) => failure.part === request.dimension)) continue
      try {
        rows.push(...await queryRows(client, property, window, request, pageKey))
      } catch (error) {
        failures.push({ part: request.dimension, error })
      }
    }
  }
  return { rows, failures }
}

/**
 * Search numbers for the main property plus any earlier addresses (domain move): added together per day, with the
 * old domain's page addresses rewritten to the new one. When an earlier address cannot be read, the main numbers are
 * still saved and the refresh reports it (PreviousPropertyError).
 */
export async function syncSearch(input: { client: Client; property: string; previousProperties?: readonly string[]; repository: Repository; now: number }) {
  const windows = await searchWindows(input.repository, input.now)
  const main = await propertyRows(input.client, input.property, windows, (key) => key)
  const rows = [...main.rows]
  const toOrigin = propertyOrigin(input.property)
  const previousFailures: unknown[] = []
  for (const previous of input.previousProperties ?? []) {
    const fromHost = propertyHost(previous)
    if (!fromHost || !toOrigin) continue
    const old = await propertyRows(input.client, previous, windows, (key) => movedPageKey(key, fromHost, toOrigin))
    rows.push(...old.rows)
    previousFailures.push(...old.failures.map((failure) => failure.error))
  }
  const saved = await input.repository.saveSearchRows(combineSearchRows(rows))
  // Nothing from the main property worked: report it as before (e.g. "google_search_analytics_403").
  if (main.failures.length === SEARCH_QUERIES.length) throw main.failures[0]!.error
  if (main.failures.length) {
    const parts = [...main.failures.map((failure) => failure.part), ...(previousFailures.length ? ['previous'] : [])]
    throw new PartialSearchError(main.failures[0]!.error, parts)
  }
  if (previousFailures.length) throw new PreviousPropertyError(previousFailures[0])
  return saved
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
  oauth?: GoogleOAuthConfig | null
  repository?: Repository
  client?: Client
  now?: number
  fetch?: typeof fetch
}) {
  const config = input.config === undefined ? googleSeoConfig() : input.config
  if (!config) return { ran: [] as SeoSyncKind[], skipped: 'not_connected' as const }
  const repository = input.repository ?? seoDashboardRepository
  const now = input.now ?? Date.now()
  let states: Map<SeoSyncKind, { lastRunAt: string | null; lastError?: string | null }>
  try {
    states = new Map((await repository.syncStates()).map((state) => [state.kind, state]))
  } catch (error) {
    if (error instanceof SeoTablesUnavailableError) return { ran: [] as SeoSyncKind[], skipped: 'tables_missing' as const }
    throw error
  }

  const oauth = input.oauth === undefined ? googleOAuthConfig() : input.oauth
  const { sources, connected } = input.client
    ? { sources: [] as TokenSource[], connected: false }
    : await searchConsoleSources({ config, oauth, repository, fetch: input.fetch })
  const client = input.client ?? createGoogleClient({ sources, fetch: input.fetch })
  const canReadSearchConsole = Boolean(input.client) || sources.length > 0
  // Page speed needs no Search Console access; it runs once anything Google-related is set up.
  if (!canReadSearchConsole && !config.pageSpeedKey) return { ran: [] as SeoSyncKind[], skipped: 'not_connected' as const }

  const due = (kind: SeoSyncKind, every: number) => {
    const state = states.get(kind)
    const last = state?.lastRunAt
    // A refresh that failed (e.g. the weekly page speed on Google's daily limit) tries again the next day, not a week later.
    const failed = Boolean(state?.lastError) && !partlyWorked(state?.lastError)
    return !last || now - Date.parse(last) >= (failed ? Math.min(every, RETRY_AFTER_FAILURE_MS) : every)
  }
  const usingConnected = () => client.activeSource?.() === 'connected_account'

  const ran: SeoSyncKind[] = []
  const attempt = async (kind: SeoSyncKind, work: () => Promise<unknown>, searchConsole: boolean) => {
    ran.push(kind)
    let error: string | null = null
    try {
      await work()
    } catch (caught) {
      error = errorCode(caught)
    }
    const viaConnected = searchConsole && usingConnected()
    await repository.recordSync(kind, error && viaConnected ? `${error}${CONNECTED_SUFFIX}` : error).catch(() => undefined)
    if (viaConnected && connected) await repository.recordGoogleConnectionUse(error).catch(() => undefined)
  }

  if (canReadSearchConsole && due('search', SEARCH_EVERY_MS)) {
    await attempt('search', () => syncSearch({ client, property: config.property, previousProperties: config.previousProperties, repository, now }), true)
  }
  if (canReadSearchConsole && due('inspection', INSPECTION_EVERY_MS)) {
    await attempt('inspection', async () => syncInspections({ client, property: config.property, repository, addresses: await input.addresses() }), true)
  }
  if (due('pagespeed', PAGESPEED_EVERY_MS)) {
    await attempt('pagespeed', async () => syncPageSpeed({ addresses: await input.pageSpeedAddresses(), key: config.pageSpeedKey, repository, now, fetch: input.fetch }), false)
  }
  return { ran, skipped: null }
}
