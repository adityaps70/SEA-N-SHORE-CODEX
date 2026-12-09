import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { LIVE_JOB_SQL } from '@/features/jobs/repository'
import { courseOpenToNewLearnersSql } from '@/features/learning/course-publication'
import type { GuideStatus } from './guide-policy'
import type { Guide, GuideInput, GuideRelatedCourse, GuideRelatedJob, GuideSummary } from './types'

/**
 * SEO round 1 (8): guides (migration 0120_seo_round_1.sql). Until the migration is applied the table does not exist: the
 * public pages and the sitemap then show no guides, and the admin pages say the guides table is not ready.
 */
type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

export class GuidesUnavailableError extends Error {
  constructor() {
    super('guides_table_missing')
  }
}

export class GuideSlugTakenError extends Error {
  constructor() {
    super('guide_slug_taken')
  }
}

export function isMissingGuidesTable(error: unknown) {
  return (error as { code?: string } | null)?.code === '42P01'
}

type GuideRow = QueryResultRow & {
  id: string
  slug: string
  title: string
  summary: string
  body_html?: string
  cover_path: string | null
  cover_alt: string | null
  related_job_ids?: string[] | null
  related_course_ids?: string[] | null
  status: GuideStatus
  published_at: string | Date | null
  created_at?: string | Date
  updated_at: string | Date
}

function iso(value: string | Date | null | undefined) {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function summaryFrom(row: GuideRow): GuideSummary {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    coverPath: row.cover_path,
    coverAlt: row.cover_alt,
    status: row.status,
    publishedAt: iso(row.published_at),
    updatedAt: iso(row.updated_at)!,
  }
}

function guideFrom(row: GuideRow): Guide {
  return {
    ...summaryFrom(row),
    bodyHtml: row.body_html ?? '',
    relatedJobIds: row.related_job_ids ?? [],
    relatedCourseIds: row.related_course_ids ?? [],
    createdAt: iso(row.created_at)!,
  }
}

const SUMMARY_COLUMNS = 'g.id, g.slug, g.title, g.summary, g.cover_path, g.cover_alt, g.status, g.published_at, g.updated_at'
const FULL_COLUMNS = `${SUMMARY_COLUMNS}, g.body_html, g.related_job_ids, g.related_course_ids, g.created_at`

export function createGuidesRepository(input: { query?: Query } = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery(text, values))

  /** Public reads: a missing table reads as "no guides yet". */
  async function publicRead<T>(fallback: T, read: () => Promise<T>): Promise<T> {
    try {
      return await read()
    } catch (error) {
      if (isMissingGuidesTable(error)) return fallback
      throw error
    }
  }

  /** Admin reads and writes: a missing table is reported, so the page can say why. */
  async function adminRun<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      if (isMissingGuidesTable(error)) throw new GuidesUnavailableError()
      if ((error as { code?: string } | null)?.code === '23505') throw new GuideSlugTakenError()
      throw error
    }
  }

  async function listPublished(limit = 100): Promise<GuideSummary[]> {
    return publicRead([], async () => {
      const rows = await queryRows(
        `select ${SUMMARY_COLUMNS} from public.guides g
         where g.status = 'published'
         order by g.published_at desc, g.id desc
         limit $1`,
        [Math.min(Math.max(Math.trunc(limit), 1), 500)],
      ) as GuideRow[]
      return rows.map(summaryFrom)
    })
  }

  async function getPublishedBySlug(slug: string): Promise<Guide | null> {
    return publicRead(null, async () => {
      const rows = await queryRows(
        `select ${FULL_COLUMNS} from public.guides g where g.slug = $1 and g.status = 'published' limit 1`,
        [slug],
      ) as GuideRow[]
      return rows[0] ? guideFrom(rows[0]) : null
    })
  }

  async function listSitemap(limit = 50_000): Promise<Array<{ slug: string; updatedAt: string }>> {
    return publicRead([], async () => {
      const rows = await queryRows(
        `select g.slug, g.updated_at from public.guides g
         where g.status = 'published'
         order by g.published_at desc, g.id desc
         limit $1`,
        [Math.min(Math.max(Math.trunc(limit), 1), 50_000)],
      ) as Array<QueryResultRow & { slug: string; updated_at: string | Date }>
      return rows.map((row) => ({ slug: row.slug, updatedAt: iso(row.updated_at)! }))
    })
  }

  /** The guide's related jobs that still take applications, in the order the admin listed them. */
  async function liveRelatedJobs(ids: readonly string[]): Promise<GuideRelatedJob[]> {
    if (!ids.length) return []
    const rows = await queryRows(
      `select j.id, j.title, coalesce(c.name, j.company_name) as company_name, j.location
       from public.jobs j
       left join public.companies c on c.id = j.company_id
       where j.id = any($1::uuid[])
         and ${LIVE_JOB_SQL}
       order by array_position($1::uuid[], j.id)`,
      [ids],
    ) as Array<QueryResultRow & { id: string; title: string; company_name: string; location: string | null }>
    return rows.map((row) => ({ id: row.id, title: row.title, companyName: row.company_name, location: row.location }))
  }

  /** The guide's related courses that are public, in the order the admin listed them. */
  async function publicRelatedCourses(ids: readonly string[]): Promise<GuideRelatedCourse[]> {
    if (!ids.length) return []
    const rows = await queryRows(
      `select course.id, course.slug, course.title,
              coalesce(company.name, application.applicant_name, 'Sea N Shore') as publisher_name
       from public.learning_courses course
       left join public.learning_mentors mentor on mentor.id = course.mentor_id
       left join public.learning_mentor_applications application
         on application.id = mentor.application_id and application.user_id = mentor.user_id
       left join public.companies company on company.id = course.company_id
       where course.id = any($1::uuid[])
         and course.revision_of_course_id is null
         and course.is_discoverable = true
         and ${courseOpenToNewLearnersSql()}
       order by array_position($1::uuid[], course.id)`,
      [ids],
    ) as Array<QueryResultRow & { id: string; slug: string; title: string; publisher_name: string }>
    return rows.map((row) => ({ id: row.id, slug: row.slug, title: row.title, publisherName: row.publisher_name }))
  }

  /** Course ids for the slugs an admin pasted (any published course; the page later shows only public ones). */
  async function courseIdsBySlugs(slugs: readonly string[]): Promise<Map<string, string>> {
    if (!slugs.length) return new Map()
    const rows = await queryRows(
      `select course.id, course.slug from public.learning_courses course
       where course.slug = any($1::text[]) and course.revision_of_course_id is null`,
      [slugs],
    ) as Array<QueryResultRow & { id: string; slug: string }>
    return new Map(rows.map((row) => [row.slug, row.id]))
  }

  /** Course slugs for the ids a guide stores, to show the admin the links they saved. */
  async function courseSlugsByIds(ids: readonly string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map()
    const rows = await queryRows(
      `select course.id, course.slug from public.learning_courses course where course.id = any($1::uuid[])`,
      [ids],
    ) as Array<QueryResultRow & { id: string; slug: string }>
    return new Map(rows.map((row) => [row.id, row.slug]))
  }

  /** Job ids that exist and are not deleted. */
  async function existingJobIds(ids: readonly string[]): Promise<Set<string>> {
    if (!ids.length) return new Set()
    const rows = await queryRows(
      `select j.id from public.jobs j where j.id = any($1::uuid[]) and j.deleted_at is null`,
      [ids],
    ) as Array<QueryResultRow & { id: string }>
    return new Set(rows.map((row) => row.id))
  }

  async function listAll(): Promise<GuideSummary[]> {
    return adminRun(async () => {
      const rows = await queryRows(
        `select ${SUMMARY_COLUMNS} from public.guides g order by g.updated_at desc, g.id desc limit 500`,
      ) as GuideRow[]
      return rows.map(summaryFrom)
    })
  }

  async function getById(id: string): Promise<Guide | null> {
    return adminRun(async () => {
      const rows = await queryRows(`select ${FULL_COLUMNS} from public.guides g where g.id = $1 limit 1`, [id]) as GuideRow[]
      return rows[0] ? guideFrom(rows[0]) : null
    })
  }

  async function create(guide: GuideInput, adminId: string): Promise<string> {
    return adminRun(async () => {
      const rows = await queryRows(
        `insert into public.guides
           (slug, title, summary, body_html, cover_path, cover_alt, related_job_ids, related_course_ids, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7::uuid[], $8::uuid[], $9, $9)
         returning id`,
        [guide.slug, guide.title, guide.summary, guide.bodyHtml, guide.coverPath, guide.coverAlt, guide.relatedJobIds, guide.relatedCourseIds, adminId],
      )
      return String(rows[0]?.id)
    })
  }

  async function update(id: string, guide: GuideInput, adminId: string): Promise<boolean> {
    return adminRun(async () => {
      const rows = await queryRows(
        `update public.guides
         set slug = $2, title = $3, summary = $4, body_html = $5, cover_path = $6, cover_alt = $7,
             related_job_ids = $8::uuid[], related_course_ids = $9::uuid[], updated_by = $10, updated_at = now()
         where id = $1
         returning id`,
        [id, guide.slug, guide.title, guide.summary, guide.bodyHtml, guide.coverPath, guide.coverAlt, guide.relatedJobIds, guide.relatedCourseIds, adminId],
      )
      return rows.length > 0
    })
  }

  /** Publishing keeps the first publication date; unpublishing turns the guide back into a draft. */
  async function setStatus(id: string, status: GuideStatus, adminId: string): Promise<GuideSummary | null> {
    return adminRun(async () => {
      const rows = await queryRows(
        `update public.guides g
         set status = $2,
             published_at = case when $2 = 'published' then coalesce(g.published_at, now()) else g.published_at end,
             updated_by = $3,
             updated_at = now()
         where g.id = $1
         returning ${SUMMARY_COLUMNS}`,
        [id, status, adminId],
      ) as GuideRow[]
      return rows[0] ? summaryFrom(rows[0]) : null
    })
  }

  async function remove(id: string): Promise<GuideSummary | null> {
    return adminRun(async () => {
      const rows = await queryRows(`delete from public.guides g where g.id = $1 returning ${SUMMARY_COLUMNS}`, [id]) as GuideRow[]
      return rows[0] ? summaryFrom(rows[0]) : null
    })
  }

  /** Admin changes are kept in the audit log, like other admin settings. */
  async function audit(adminId: string, action: 'guide.saved' | 'guide.published' | 'guide.unpublished' | 'guide.deleted', guideId: string, slug: string) {
    await queryRows(
      `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
       values ($1, $2, 'guide', $3, $4::jsonb)`,
      [adminId, action, guideId, JSON.stringify({ slug })],
    )
  }

  return {
    audit,
    listPublished, getPublishedBySlug, listSitemap, liveRelatedJobs, publicRelatedCourses,
    courseIdsBySlugs, courseSlugsByIds, existingJobIds, listAll, getById, create, update, setStatus, remove,
  }
}

export const guidesRepository = createGuidesRepository()
