import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'

/**
 * SEO round 1 (10): what the worker copies from Google (migration 0120_seo_round_1.sql): daily search numbers, index
 * status per address and weekly page-speed scores, plus when each refresh last ran. Until the migration is applied
 * the tables do not exist and the dashboard shows sample data.
 */
type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

export const SEARCH_DIMENSIONS = ['total', 'page', 'query', 'appearance', 'country', 'device'] as const
export type SearchDimension = (typeof SEARCH_DIMENSIONS)[number]
export const SEO_SYNC_KINDS = ['search', 'inspection', 'pagespeed'] as const
export type SeoSyncKind = (typeof SEO_SYNC_KINDS)[number]

export type SearchRow = { day: string; dimension: SearchDimension; key: string; clicks: number; impressions: number; position: number | null }
export type SearchTotals = { clicks: number; impressions: number; ctr: number; position: number | null }
export type SearchCount = { key: string; clicks: number; impressions: number; position: number | null }
export type SearchDay = { day: string; clicks: number; impressions: number }

export type SearchReport = {
  totals: SearchTotals
  previous: SearchTotals
  days: SearchDay[]
  queries: SearchCount[]
  pages: SearchCount[]
  appearances: SearchCount[]
  countries: SearchCount[]
}

export type UrlInspection = {
  url: string
  verdict: string | null
  coverageState: string | null
  indexingState: string | null
  googleCanonical: string | null
  lastCrawlAt: string | null
  jobPostingVerdict: string | null
  jobPostingIssues: number
  error: string | null
}

export type IndexingReport = {
  checked: number
  indexed: number
  notIndexed: number
  jobPostingsValid: number
  jobPostingsWithIssues: number
  problems: Array<UrlInspection & { inspectedAt: string }>
}

export type PageSpeedResult = { url: string; strategy: 'mobile' | 'desktop'; checkedOn: string; performance: number | null; lcpMs: number | null; cls: number | null; inpMs: number | null; tbtMs: number | null }
export type SeoSyncState = { kind: SeoSyncKind; lastRunAt: string | null; lastOkAt: string | null; lastError: string | null }

/** The connected Google account (migration 0122). The refresh token stays sealed here; only the worker and Disconnect open it. */
export type GoogleConnection = {
  sealedRefreshToken: string
  property: string
  permissionLevel: string | null
  connectedBy: string | null
  connectedByName: string | null
  connectedAt: string
  lastUsedAt: string | null
  lastError: string | null
}

export class SeoTablesUnavailableError extends Error {
  constructor() {
    super('seo_tables_missing')
  }
}

const number = (value: unknown) => Number(value ?? 0) || 0
const nullableNumber = (value: unknown) => (value === null || value === undefined ? null : Number(value))
const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : value ? new Date(String(value)).toISOString() : null)

function totalsFrom(row: QueryResultRow | undefined): SearchTotals {
  const clicks = number(row?.clicks)
  const impressions = number(row?.impressions)
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: row?.position === null || row?.position === undefined ? null : Number(Number(row.position).toFixed(1)) }
}

export function createSeoDashboardRepository(input: { query?: Query } = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery(text, values))

  async function run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '42P01') throw new SeoTablesUnavailableError()
      throw error
    }
  }

  /** Saves search rows; a day already saved is replaced (Google's recent numbers settle over a few days). */
  async function saveSearchRows(rows: readonly SearchRow[]) {
    if (!rows.length) return 0
    return run(async () => {
      let saved = 0
      for (let start = 0; start < rows.length; start += 500) {
        const chunk = rows.slice(start, start + 500)
        await queryRows(
          `insert into public.seo_search_daily (day, dimension, key, clicks, impressions, position)
           select * from unnest($1::date[], $2::text[], $3::text[], $4::int[], $5::int[], $6::numeric[])
           on conflict (day, dimension, key)
           do update set clicks = excluded.clicks, impressions = excluded.impressions, position = excluded.position, fetched_at = now()`,
          [
            chunk.map((row) => row.day),
            chunk.map((row) => row.dimension),
            chunk.map((row) => row.key.slice(0, 500)),
            chunk.map((row) => Math.max(0, Math.round(row.clicks))),
            chunk.map((row) => Math.max(0, Math.round(row.impressions))),
            chunk.map((row) => (row.position === null ? null : Number(row.position.toFixed(2)))),
          ],
        )
        saved += chunk.length
      }
      return saved
    })
  }

  /** Search numbers from `from` to `to`, and the same number of days before, for comparison. */
  async function searchReport(from: string, to: string): Promise<SearchReport | null> {
    return run(async () => {
      const totalsSql = `select sum(clicks)::int as clicks, sum(impressions)::int as impressions,
                                sum(position * impressions) / nullif(sum(impressions), 0) as position
                         from public.seo_search_daily where dimension = 'total' and day between $1::date and $2::date`
      const grouped = (dimension: SearchDimension, limit: number) => queryRows(
        `select key, sum(clicks)::int as clicks, sum(impressions)::int as impressions,
                sum(position * impressions) / nullif(sum(impressions), 0) as position
         from public.seo_search_daily
         where dimension = $3 and day between $1::date and $2::date
         group by key
         order by clicks desc, impressions desc, key
         limit ${limit}`,
        [from, to, dimension],
      )
      const [totals, previous, days, queries, pages, appearances, countries] = await Promise.all([
        queryRows(totalsSql, [from, to]),
        queryRows(totalsSql.replace('between $1::date and $2::date', 'between $1::date - ($2::date - $1::date + 1) and $1::date - 1'), [from, to]),
        queryRows(
          `select to_char(day, 'YYYY-MM-DD') as day, clicks, impressions from public.seo_search_daily
           where dimension = 'total' and day between $1::date and $2::date order by day`,
          [from, to],
        ),
        grouped('query', 25),
        grouped('page', 25),
        grouped('appearance', 10),
        grouped('country', 10),
      ])
      if (!days.length) return null
      const counts = (rows: QueryResultRow[]) => rows.map((row) => ({
        key: String(row.key),
        clicks: number(row.clicks),
        impressions: number(row.impressions),
        position: row.position === null || row.position === undefined ? null : Number(Number(row.position).toFixed(1)),
      }))
      return {
        totals: totalsFrom(totals[0]),
        previous: totalsFrom(previous[0]),
        days: days.map((row) => ({ day: String(row.day), clicks: number(row.clicks), impressions: number(row.impressions) })),
        queries: counts(queries),
        pages: counts(pages),
        appearances: counts(appearances),
        countries: counts(countries),
      }
    })
  }

  /** Addresses to inspect next: never inspected first, then the longest ago. */
  async function addressesToInspect(candidates: readonly string[], limit: number): Promise<string[]> {
    if (!candidates.length || limit <= 0) return []
    return run(async () => {
      const rows = await queryRows(
        `select candidate.url
         from unnest($1::text[]) with ordinality as candidate(url, position)
         left join public.seo_url_inspections inspection on inspection.url = candidate.url
         order by inspection.inspected_at asc nulls first, candidate.position
         limit $2`,
        [candidates, limit],
      )
      return rows.map((row) => String(row.url))
    })
  }

  async function saveInspection(result: UrlInspection) {
    return run(async () => {
      await queryRows(
        `insert into public.seo_url_inspections
           (url, verdict, coverage_state, indexing_state, google_canonical, last_crawl_at, job_posting_verdict, job_posting_issues, error, inspected_at)
         values ($1, $2, $3, $4, $5, $6::timestamptz, $7, $8, $9, now())
         on conflict (url) do update set
           verdict = excluded.verdict, coverage_state = excluded.coverage_state, indexing_state = excluded.indexing_state,
           google_canonical = excluded.google_canonical, last_crawl_at = excluded.last_crawl_at,
           job_posting_verdict = excluded.job_posting_verdict, job_posting_issues = excluded.job_posting_issues,
           error = excluded.error, inspected_at = now()`,
        [result.url.slice(0, 1000), result.verdict, result.coverageState, result.indexingState, result.googleCanonical?.slice(0, 1000) ?? null, result.lastCrawlAt, result.jobPostingVerdict, result.jobPostingIssues, result.error],
      )
    })
  }

  /** Index status of the addresses inspected in the last 30 days; addresses no longer in the sitemap drop out. */
  async function indexingReport(): Promise<IndexingReport | null> {
    return run(async () => {
      const [counts, problems] = await Promise.all([
        queryRows(
          `select count(*)::int as checked,
                  count(*) filter (where verdict = 'PASS')::int as indexed,
                  count(*) filter (where verdict is not null and verdict <> 'PASS')::int as not_indexed,
                  count(*) filter (where job_posting_verdict = 'PASS' and job_posting_issues = 0)::int as job_valid,
                  count(*) filter (where job_posting_verdict is not null and (job_posting_verdict <> 'PASS' or job_posting_issues > 0))::int as job_issues
           from public.seo_url_inspections where inspected_at > now() - interval '30 days'`,
        ),
        queryRows(
          `select url, verdict, coverage_state, indexing_state, google_canonical, last_crawl_at, job_posting_verdict, job_posting_issues, error, inspected_at
           from public.seo_url_inspections
           where inspected_at > now() - interval '30 days'
             and (verdict is distinct from 'PASS' or job_posting_issues > 0 or error is not null)
           order by inspected_at desc
           limit 50`,
        ),
      ])
      const row = counts[0]
      if (!number(row?.checked)) return null
      return {
        checked: number(row?.checked),
        indexed: number(row?.indexed),
        notIndexed: number(row?.not_indexed),
        jobPostingsValid: number(row?.job_valid),
        jobPostingsWithIssues: number(row?.job_issues),
        problems: problems.map((problem) => ({
          url: String(problem.url),
          verdict: problem.verdict ?? null,
          coverageState: problem.coverage_state ?? null,
          indexingState: problem.indexing_state ?? null,
          googleCanonical: problem.google_canonical ?? null,
          lastCrawlAt: iso(problem.last_crawl_at),
          jobPostingVerdict: problem.job_posting_verdict ?? null,
          jobPostingIssues: number(problem.job_posting_issues),
          error: problem.error ?? null,
          inspectedAt: iso(problem.inspected_at)!,
        })),
      }
    })
  }

  async function savePageSpeed(result: PageSpeedResult) {
    return run(async () => {
      await queryRows(
        `insert into public.seo_pagespeed (url, strategy, checked_on, performance, lcp_ms, cls, inp_ms, tbt_ms)
         values ($1, $2, $3::date, $4, $5, $6, $7, $8)
         on conflict (url, strategy, checked_on) do update set
           performance = excluded.performance, lcp_ms = excluded.lcp_ms, cls = excluded.cls, inp_ms = excluded.inp_ms, tbt_ms = excluded.tbt_ms`,
        [result.url, result.strategy, result.checkedOn, result.performance, result.lcpMs, result.cls, result.inpMs, result.tbtMs],
      )
    })
  }

  /** The latest score per address and device, with the one before it for comparison. */
  async function pageSpeedLatest(): Promise<Array<PageSpeedResult & { previousPerformance: number | null }>> {
    return run(async () => {
      const rows = await queryRows(
        `select url, strategy, to_char(checked_on, 'YYYY-MM-DD') as checked_on, performance, lcp_ms, cls, inp_ms, tbt_ms, previous_performance
         from (
           select s.*, lead(s.performance) over (partition by s.url, s.strategy order by s.checked_on desc) as previous_performance,
                  row_number() over (partition by s.url, s.strategy order by s.checked_on desc) as position
           from public.seo_pagespeed s
           where s.checked_on > current_date - 120
         ) ranked
         where position = 1
         order by url, strategy desc`,
      )
      return rows.map((row) => ({
        url: String(row.url),
        strategy: row.strategy === 'desktop' ? 'desktop' : 'mobile',
        checkedOn: String(row.checked_on),
        performance: nullableNumber(row.performance),
        lcpMs: nullableNumber(row.lcp_ms),
        cls: nullableNumber(row.cls),
        inpMs: nullableNumber(row.inp_ms),
        tbtMs: nullableNumber(row.tbt_ms),
        previousPerformance: nullableNumber(row.previous_performance),
      }))
    })
  }

  async function syncStates(): Promise<SeoSyncState[]> {
    return run(async () => {
      const rows = await queryRows(`select kind, last_run_at, last_ok_at, last_error from public.seo_sync_runs`)
      return rows.map((row) => ({ kind: row.kind as SeoSyncKind, lastRunAt: iso(row.last_run_at), lastOkAt: iso(row.last_ok_at), lastError: row.last_error ?? null }))
    })
  }

  /**
   * "Refresh now": the worker runs every refresh that last ran over an hour ago at its next check (within minutes).
   * Refreshes that ran in the last hour are left alone, so repeated clicks cannot use up Google's daily limits.
   */
  async function requestRefresh() {
    return run(async () => {
      const rows = await queryRows(
        `update public.seo_sync_runs set last_run_at = null
         where last_run_at is not null and last_run_at < now() - interval '1 hour'
         returning kind`,
      )
      return rows.map((row) => row.kind as SeoSyncKind)
    })
  }

  /** The first day with saved search numbers, or null when there are none yet. */
  async function earliestSearchDay(): Promise<string | null> {
    return run(async () => {
      const rows = await queryRows(`select to_char(min(day), 'YYYY-MM-DD') as day from public.seo_search_daily where dimension = 'total'`)
      return rows[0]?.day ? String(rows[0].day) : null
    })
  }

  /** Records a refresh (an "@previous" or "@partial:" error still counts as a refresh: numbers were saved); `error` is a short code such as "google_url_inspection_403", never a message from Google. */
  async function recordSync(kind: SeoSyncKind, error: string | null) {
    return run(async () => {
      await queryRows(
        `insert into public.seo_sync_runs (kind, last_run_at, last_ok_at, last_error)
         values ($1, now(), case when $2::text is null or $2::text like '%@previous%' or $2::text like '%@partial:%' then now() end, $2)
         on conflict (kind) do update set
           last_run_at = now(),
           last_ok_at = case when $2::text is null or $2::text like '%@previous%' or $2::text like '%@partial:%' then now() else public.seo_sync_runs.last_ok_at end,
           last_error = $2`,
        [kind, error ? error.slice(0, 200) : null],
      )
    })
  }

  /** The connected Google account, or null. Throws SeoTablesUnavailableError before migration 0122. */
  async function googleConnection(): Promise<GoogleConnection | null> {
    return run(async () => {
      const rows = await queryRows(
        `select c.sealed_refresh_token, c.property, c.permission_level, c.connected_by, p.full_name as connected_by_name,
                c.connected_at, c.last_used_at, c.last_error
         from public.seo_google_connections c
         left join public.profiles p on p.id = c.connected_by
         where c.id = 1`,
      )
      const row = rows[0]
      if (!row) return null
      return {
        sealedRefreshToken: String(row.sealed_refresh_token),
        property: String(row.property),
        permissionLevel: row.permission_level ?? null,
        connectedBy: row.connected_by ?? null,
        connectedByName: row.connected_by_name ?? null,
        connectedAt: iso(row.connected_at) ?? new Date(0).toISOString(),
        lastUsedAt: iso(row.last_used_at),
        lastError: row.last_error ?? null,
      }
    })
  }

  /** Saves (or replaces) the one connected account. `sealedRefreshToken` must already be sealed. */
  async function saveGoogleConnection(input: { sealedRefreshToken: string; property: string; permissionLevel: string | null; connectedBy: string }) {
    return run(async () => {
      await queryRows(
        `insert into public.seo_google_connections (id, sealed_refresh_token, property, permission_level, connected_by, connected_at, last_used_at, last_error)
         values (1, $1, $2, $3, $4, now(), null, null)
         on conflict (id) do update set
           sealed_refresh_token = excluded.sealed_refresh_token,
           property = excluded.property,
           permission_level = excluded.permission_level,
           connected_by = excluded.connected_by,
           connected_at = now(),
           last_used_at = null,
           last_error = null`,
        [input.sealedRefreshToken, input.property.slice(0, 300), input.permissionLevel, input.connectedBy],
      )
    })
  }

  async function deleteGoogleConnection() {
    return run(async () => {
      const rows = await queryRows(`delete from public.seo_google_connections where id = 1 returning id`)
      return rows.length > 0
    })
  }

  /** After the worker used the connected account: when, and a short error code if it failed (null when it worked). */
  async function recordGoogleConnectionUse(error: string | null) {
    return run(async () => {
      await queryRows(
        `update public.seo_google_connections set last_used_at = now(), last_error = $1 where id = 1`,
        [error ? error.slice(0, 200) : null],
      )
    })
  }

  async function audit(adminId: string, action: 'seo.google_connected' | 'seo.google_disconnected', metadata: Record<string, string | null>) {
    await queryRows(
      `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
       values ($1, $2, 'seo_google_connection', '1', $3::jsonb)`,
      [adminId, action, JSON.stringify(metadata)],
    )
  }

  return {
    saveSearchRows, searchReport, addressesToInspect, saveInspection, indexingReport, savePageSpeed, pageSpeedLatest, syncStates, recordSync,
    requestRefresh, earliestSearchDay,
    googleConnection, saveGoogleConnection, deleteGoogleConnection, recordGoogleConnectionUse, audit,
  }
}

export const seoDashboardRepository = createSeoDashboardRepository()
