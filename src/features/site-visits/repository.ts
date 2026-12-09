import { randomBytes } from 'node:crypto'
import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import type { VisitDevice } from './visit-policy'

/**
 * SEO round 1 (9): page visits (migration 0120_seo_round_1.sql: public.site_visits and public.site_visit_keys). One
 * row per day, page and anonymous visitor, with a view count. Until the migration is applied the tables do not exist:
 * visits are then not counted (quietly) and the admin page says so.
 */
type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

export class SiteVisitsUnavailableError extends Error {
  constructor() {
    super('site_visits_table_missing')
  }
}

function isMissingTable(error: unknown) {
  return (error as { code?: string } | null)?.code === '42P01'
}

export type SiteVisit = {
  day: string
  path: string
  visitor: string
  source: string
  country: string | null
  device: VisitDevice
  member: boolean
}

export type SiteVisitTotals = { visitors: number; views: number; signedOutVisitors: number }
export type SiteVisitDay = { day: string; visitors: number; views: number }
export type SiteVisitCount = { label: string; visitors: number; views: number }

export type SiteVisitReport = {
  from: string
  to: string
  totals: SiteVisitTotals
  days: SiteVisitDay[]
  pages: SiteVisitCount[]
  sources: SiteVisitCount[]
  countries: SiteVisitCount[]
  devices: SiteVisitCount[]
}

/** How long visit rows are kept: a little over a year, for year-on-year comparisons. */
export const SITE_VISIT_RETENTION_DAYS = 400

const number = (value: unknown) => Number(value ?? 0) || 0

export function createSiteVisitsRepository(input: { query?: Query } = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery(text, values))
  // The day's key, kept in this task's memory so a page view costs one query. Other tasks read the same row.
  let cachedKey: { day: string; key: string } | null = null

  /** The random key for a day, made by whichever task asks first. */
  async function dayKey(day: string): Promise<string> {
    if (cachedKey?.day === day) return cachedKey.key
    const rows = await queryRows(
      `with created as (
         insert into public.site_visit_keys (day, key) values ($1::date, $2)
         on conflict (day) do nothing
         returning key
       )
       select key from created
       union all
       select key from public.site_visit_keys where day = $1::date
       limit 1`,
      [day, randomBytes(24).toString('hex')],
    ) as Array<QueryResultRow & { key: string }>
    const key = rows[0]?.key
    if (!key) throw new Error('site_visit_key_missing')
    cachedKey = { day, key }
    return key
  }

  /** Counts one page view. A visitor seen again on the same page that day adds a view, not a visitor. */
  async function record(visit: SiteVisit) {
    await queryRows(
      `insert into public.site_visits (day, path, visitor, source, country, device, member)
       values ($1::date, $2, $3, $4, $5, $6, $7)
       on conflict (day, path, visitor)
       do update set views = least(public.site_visits.views + 1, 10000),
                     member = public.site_visits.member or excluded.member`,
      [visit.day, visit.path, visit.visitor, visit.source, visit.country, visit.device, visit.member],
    )
  }

  /** Deletes day keys older than yesterday (so codes cannot be recomputed) and visit rows past retention. */
  async function purge(today: string) {
    const keys = await queryRows(`delete from public.site_visit_keys where day < $1::date - 1 returning day`, [today])
    const visits = await queryRows(
      `with gone as (
         delete from public.site_visits
         where ctid in (select ctid from public.site_visits where day < $1::date - $2::int limit 50000)
         returning 1
       )
       select count(*)::int as count from gone`,
      [today, SITE_VISIT_RETENTION_DAYS],
    )
    return { keys: keys.length, visits: number(visits[0]?.count) }
  }

  /** Visits from `from` to `to` (YYYY-MM-DD, both included). Only "signed-out" visits show how search brings people. */
  async function report(from: string, to: string, options: { signedOutOnly?: boolean } = {}): Promise<SiteVisitReport> {
    try {
      const where = `v.day between $1::date and $2::date${options.signedOutOnly ? ' and not v.member' : ''}`
      const values = [from, to]
      const grouped = (column: string, extra = '', limit = 20) => queryRows(
        `select ${column} as label, count(distinct (v.day, v.visitor))::int as visitors, sum(v.views)::int as views
         from public.site_visits v
         where ${where}${extra}
         group by 1
         order by visitors desc, views desc, label
         limit ${limit}`,
        values,
      )
      const [totals, days, pages, sources, countries, devices] = await Promise.all([
        queryRows(
          `select count(distinct (v.day, v.visitor))::int as visitors,
                  coalesce(sum(v.views), 0)::int as views,
                  count(distinct (v.day, v.visitor)) filter (where not v.member)::int as signed_out_visitors
           from public.site_visits v
           where ${where}`,
          values,
        ),
        queryRows(
          `select to_char(v.day, 'YYYY-MM-DD') as day, count(distinct v.visitor)::int as visitors, sum(v.views)::int as views
           from public.site_visits v
           where ${where}
           group by v.day
           order by v.day`,
          values,
        ),
        grouped('v.path'),
        grouped('v.source', ` and v.source <> 'internal'`),
        grouped(`coalesce(v.country, '')`),
        grouped('v.device', '', 3),
      ])
      const counts = (rows: QueryResultRow[]): SiteVisitCount[] =>
        rows.map((row) => ({ label: String(row.label ?? ''), visitors: number(row.visitors), views: number(row.views) }))
      return {
        from,
        to,
        totals: { visitors: number(totals[0]?.visitors), views: number(totals[0]?.views), signedOutVisitors: number(totals[0]?.signed_out_visitors) },
        days: days.map((row) => ({ day: String(row.day), visitors: number(row.visitors), views: number(row.views) })),
        pages: counts(pages),
        sources: counts(sources),
        countries: counts(countries),
        devices: counts(devices),
      }
    } catch (error) {
      if (isMissingTable(error)) throw new SiteVisitsUnavailableError()
      throw error
    }
  }

  return { dayKey, record, purge, report }
}

export const siteVisitsRepository = createSiteVisitsRepository()
