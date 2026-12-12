import { siteVisitsRepository, SiteVisitsUnavailableError, type SiteVisitReport } from '@/features/site-visits/repository'
import { visitDay } from '@/features/site-visits/visit-policy'
import {
  seoDashboardRepository, SeoTablesUnavailableError, type IndexingReport, type PageSpeedResult, type SearchReport, type SeoSyncState,
} from './repository'
import { googleSeoConfig, PARTIAL_SEARCH_MARK, partlyWorked, PREVIOUS_PROPERTY_SUFFIX } from './google-config'
import { CONNECTED_SUFFIX, googleOAuthConfig } from './google-connection'
import {
  emptyIndexingReport, emptySearchReport, emptyVisitReport, sampleIndexingReport, samplePageSpeed, sampleSearchReport, sampleVisitReport,
} from './sample-data'

/**
 * SEO round 1 (10): everything Admin › SEO shows, for one date range. Each section is real data when there is some.
 * When there is none, production shows the section empty with a note ("no numbers yet"); sample data, marked as such,
 * is only shown outside production before the tables exist (local development and tests).
 */
export const SEO_RANGES = [7, 28, 90] as const
export type SeoRange = (typeof SEO_RANGES)[number]

/** `empty`: real, but nothing to show yet (the page says why instead of showing zeros). */
export type Section<T> = { data: T; sample: boolean; empty: boolean }

export type SeoDashboard = {
  range: SeoRange
  signedOutOnly: boolean
  visits: Section<SiteVisitReport>
  search: Section<SearchReport>
  indexing: Section<IndexingReport>
  pageSpeed: Section<Array<PageSpeedResult & { previousPerformance: number | null }>>
  sync: SeoSyncState[]
  /** The Search Console properties read: the main one, plus earlier addresses whose numbers are added (domain move). */
  searchProperties: { main: string; previous: string[] } | null
  /** Short problems for the owner, e.g. URL Inspection refused because the service account is Restricted. */
  notices: string[]
  tablesReady: boolean
}

const DAY_MS = 86_400_000

function shift(day: string, days: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

export function parseRange(value: unknown): SeoRange {
  const range = Number(value)
  return (SEO_RANGES as readonly number[]).includes(range) ? (range as SeoRange) : 28
}

const SEARCH_PART_LABELS: Record<string, string> = {
  total: 'daily totals', page: 'pages', query: 'searches', appearance: 'search features', country: 'countries', device: 'devices', previous: 'the old address',
}

export function syncNotices(states: readonly SeoSyncState[]): string[] {
  const notices: string[] = []
  for (const state of states) {
    const raw = state.lastError
    if (!raw) continue
    // SEO round 1 (10, fallback): "@connected" marks an error from the administrator's connected Google account.
    const connected = raw.endsWith(CONNECTED_SUFFIX)
    const unwrapped = connected ? raw.slice(0, -CONNECTED_SUFFIX.length) : raw
    // Some search queries failed ("@partial:appearance,country"); the others were saved.
    const partial = unwrapped.indexOf(PARTIAL_SEARCH_MARK)
    if (partial >= 0) {
      const code = unwrapped.slice(0, partial)
      const parts = unwrapped.slice(partial + PARTIAL_SEARCH_MARK.length).split(',').map((part) => SEARCH_PART_LABELS[part] ?? part)
      notices.push(`Some search numbers could not be read from Google (${parts.join(', ')}: ${code}). The rest were saved; it tries again at the next refresh.`)
      continue
    }
    // Domain move: "@previous" marks a failure on the old address's property; the main numbers were still saved.
    if (unwrapped.endsWith(PREVIOUS_PROPERTY_SUFFIX)) {
      const code = unwrapped.slice(0, -PREVIOUS_PROPERTY_SUFFIX.length)
      notices.push(/^google_search_analytics_40[13]$/.test(code)
        ? 'Google refused the search numbers of the old address, so they are left out. The Google account used needs access to that Search Console property too.'
        : `The search numbers of the old address could not be read (${code}), so they are left out this time. It tries again at the next refresh.`)
      continue
    }
    const error = unwrapped
    if (state.kind === 'inspection' && /^google_url_inspection_40[13]$/.test(error)) {
      notices.push(connected
        ? 'Google refused the index checks (URL Inspection) for the connected Google account. It needs Owner or Full permission on the Search Console property.'
        : 'Google refused the index checks (URL Inspection). In Search Console › Settings › Users and permissions, set the service account to Full, then wait for the next daily refresh.')
    } else if (/^google_token_/.test(error)) {
      notices.push(connected
        ? 'Google no longer accepts the connected Google account (the sign-in was removed or expired). Use "Connect Google account" again.'
        : 'Google did not accept the service account key. Check the key saved in AWS (SSM) and that its Google Cloud project has the Search Console API switched on.')
    } else if (/^google_search_analytics_40[13]$/.test(error)) {
      notices.push(connected
        ? 'Google refused the search numbers for the connected Google account. Connect an account that can see the Search Console property.'
        : 'Google refused the search numbers. Add the service account as a user of the Search Console property, or use "Connect Google account".')
    } else if (/_429$/.test(error)) {
      notices.push(`Google's daily limit was reached for ${state.kind === 'pagespeed' ? 'page speed' : state.kind === 'inspection' ? 'index checks' : 'search numbers'}; the next refresh tries again.`)
    } else {
      notices.push(`The last ${state.kind === 'pagespeed' ? 'page speed' : state.kind === 'inspection' ? 'index check' : 'search'} refresh failed (${error}). It tries again tomorrow.`)
    }
  }
  return notices
}

/** What the "Google connection" panel shows. Never the token: only whether one is saved, by whom and when. */
export type GoogleConnectionStatus = {
  /** The OAuth client and sealing key are set on this server (else Connect explains what Architecture must add). */
  configured: boolean
  /** False before migration 0122. */
  tableReady: boolean
  connection: {
    property: string
    permissionLevel: string | null
    connectedByName: string | null
    connectedAt: string
    lastUsedAt: string | null
    lastError: string | null
  } | null
}

export async function loadGoogleConnectionStatus(configured = Boolean(googleOAuthConfig())): Promise<GoogleConnectionStatus> {
  try {
    const connection = await seoDashboardRepository.googleConnection()
    if (!connection) return { configured, tableReady: true, connection: null }
    return {
      configured,
      tableReady: true,
      connection: {
        property: connection.property,
        permissionLevel: connection.permissionLevel,
        connectedByName: connection.connectedByName,
        connectedAt: connection.connectedAt,
        lastUsedAt: connection.lastUsedAt,
        lastError: connection.lastError,
      },
    }
  } catch (error) {
    if (error instanceof SeoTablesUnavailableError) return { configured, tableReady: false, connection: null }
    throw error
  }
}

export async function loadSeoDashboard(input: { range: SeoRange; signedOutOnly: boolean; now?: Date; sampleAllowed?: boolean }): Promise<SeoDashboard> {
  // Owner (12 Dec): the live site never shows sample data. Without numbers, a section is empty and says why.
  const sampleAllowed = input.sampleAllowed ?? process.env.NODE_ENV !== 'production'
  const today = visitDay(input.now ?? new Date())
  const visitsFrom = shift(today, -(input.range - 1))
  // Search Console is about two days behind, so its range ends earlier.
  const searchTo = shift(today, -2)
  const searchFrom = shift(searchTo, -(input.range - 1))

  let tablesReady = true
  const missing = (error: unknown) => {
    if (error instanceof SiteVisitsUnavailableError || error instanceof SeoTablesUnavailableError) {
      tablesReady = false
      return true
    }
    return false
  }
  const orSample = async <T>(load: () => Promise<T | null>, sample: () => T, empty: () => T): Promise<Section<T>> => {
    const fallback = (): Section<T> => (sampleAllowed ? { data: sample(), sample: true, empty: false } : { data: empty(), sample: false, empty: true })
    try {
      const data = await load()
      return data ? { data, sample: false, empty: false } : fallback()
    } catch (error) {
      if (missing(error)) return fallback()
      throw error
    }
  }

  const [visits, search, indexing, pageSpeed, sync] = await Promise.all([
    orSample(() => siteVisitsRepository.report(visitsFrom, today, { signedOutOnly: input.signedOutOnly }), () => sampleVisitReport(visitsFrom, today), () => emptyVisitReport(visitsFrom, today)),
    orSample(() => seoDashboardRepository.searchReport(searchFrom, searchTo), () => sampleSearchReport(searchFrom, searchTo), () => emptySearchReport(searchFrom, searchTo)),
    orSample(() => seoDashboardRepository.indexingReport(), sampleIndexingReport, emptyIndexingReport),
    orSample(async () => {
      const rows = await seoDashboardRepository.pageSpeedLatest()
      return rows.length ? rows : null
    }, samplePageSpeed, () => []),
    seoDashboardRepository.syncStates().catch((error) => {
      if (missing(error)) return [] as SeoSyncState[]
      throw error
    }),
  ])

  const config = googleSeoConfig()
  const searchProperties = config ? { main: config.property, previous: config.previousProperties ?? [] } : null
  return { range: input.range, signedOutOnly: input.signedOutOnly, visits, search, indexing, pageSpeed, sync, searchProperties, notices: syncNotices(sync), tablesReady }
}

const REFRESH_LABELS: Record<SeoSyncState['kind'], string> = { search: 'Search numbers', inspection: 'Index checks', pagespeed: 'Page speed' }
const REFRESH_EVERY: Record<SeoSyncState['kind'], string> = { search: 'daily', inspection: 'daily', pagespeed: 'weekly' }

/** One line per Google refresh for the "Google refreshes" panel: when it last ran and whether that worked. */
export function refreshRows(states: readonly SeoSyncState[]) {
  return (['search', 'inspection', 'pagespeed'] as const).map((kind) => {
    const state = states.find((entry) => entry.kind === kind)
    return {
      kind,
      label: REFRESH_LABELS[kind],
      every: REFRESH_EVERY[kind],
      lastRunAt: state?.lastRunAt ?? null,
      lastOkAt: state?.lastOkAt ?? null,
      failed: Boolean(state?.lastError) && !partlyWorked(state?.lastError),
      /** Saved numbers, but some queries (or the old address) failed. */
      partial: partlyWorked(state?.lastError),
      requested: Boolean(state) && !state?.lastRunAt,
    }
  })
}
