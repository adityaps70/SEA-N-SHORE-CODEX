import { siteVisitsRepository, SiteVisitsUnavailableError, type SiteVisitReport } from '@/features/site-visits/repository'
import { visitDay } from '@/features/site-visits/visit-policy'
import {
  seoDashboardRepository, SeoTablesUnavailableError, type IndexingReport, type PageSpeedResult, type SearchReport, type SeoSyncState,
} from './repository'
import { CONNECTED_SUFFIX, googleOAuthConfig } from './google-connection'
import { sampleIndexingReport, samplePageSpeed, sampleSearchReport, sampleVisitReport } from './sample-data'

/**
 * SEO round 1 (10): everything Admin › SEO shows, for one date range. Each section is real data when there is some,
 * otherwise sample data marked as such (before migration 0120 and before Google is connected).
 */
export const SEO_RANGES = [7, 28, 90] as const
export type SeoRange = (typeof SEO_RANGES)[number]

export type Section<T> = { data: T; sample: boolean }

export type SeoDashboard = {
  range: SeoRange
  signedOutOnly: boolean
  visits: Section<SiteVisitReport>
  search: Section<SearchReport>
  indexing: Section<IndexingReport>
  pageSpeed: Section<Array<PageSpeedResult & { previousPerformance: number | null }>>
  sync: SeoSyncState[]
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

export function syncNotices(states: readonly SeoSyncState[]): string[] {
  const notices: string[] = []
  for (const state of states) {
    const raw = state.lastError
    if (!raw) continue
    // SEO round 1 (10, fallback): "@connected" marks an error from the administrator's connected Google account.
    const connected = raw.endsWith(CONNECTED_SUFFIX)
    const error = connected ? raw.slice(0, -CONNECTED_SUFFIX.length) : raw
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
  /** False before migration 0121. */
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

export async function loadSeoDashboard(input: { range: SeoRange; signedOutOnly: boolean; now?: Date }): Promise<SeoDashboard> {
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
  const orSample = async <T>(load: () => Promise<T | null>, sample: () => T): Promise<Section<T>> => {
    try {
      const data = await load()
      return data ? { data, sample: false } : { data: sample(), sample: true }
    } catch (error) {
      if (missing(error)) return { data: sample(), sample: true }
      throw error
    }
  }

  const [visits, search, indexing, pageSpeed, sync] = await Promise.all([
    orSample(() => siteVisitsRepository.report(visitsFrom, today, { signedOutOnly: input.signedOutOnly }), () => sampleVisitReport(visitsFrom, today)),
    orSample(() => seoDashboardRepository.searchReport(searchFrom, searchTo), () => sampleSearchReport(searchFrom, searchTo)),
    orSample(() => seoDashboardRepository.indexingReport(), sampleIndexingReport),
    orSample(async () => {
      const rows = await seoDashboardRepository.pageSpeedLatest()
      return rows.length ? rows : null
    }, samplePageSpeed),
    seoDashboardRepository.syncStates().catch((error) => {
      if (missing(error)) return [] as SeoSyncState[]
      throw error
    }),
  ])

  return { range: input.range, signedOutOnly: input.signedOutOnly, visits, search, indexing, pageSpeed, sync, notices: syncNotices(sync), tablesReady }
}
