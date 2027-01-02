import type { QueryResultRow } from 'pg'
import { query as databaseQuery, withTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { loadTrainingCompany, type Query, type TrainingActor } from './company-access'
import { STAFF_COURSE_CONSENT_VERSIONS } from './private-training-rules'
import { REPORT_PAGE_SIZE, REPORT_STATUSES, trainingReportCsv, type ReportFilters, type ReportRow, type ReportStatus } from './report-rules'
import { STAFF_COURSE_JOINS, STAFF_COURSE_LIVE_SQL } from './staff-courses-repository'

/**
 * Company private training, the training report (owner, 29 Dec 2026). For the organization's training managers only:
 * one row per staff member and course, across its live staff-only courses and the courses it assigned seats for.
 *
 * - Staff on the list (sharing or "Not sharing") appear; removed staff never do.
 * - Staff-only courses: every staff member on the list gets a row for every live staff-only course (owner, 29 Dec).
 *   - Sharing (active, consent v2): their progress. A course they have no active or completed enrolment in shows
 *     "Not started" with nothing else; a class (batch) course where they are in no class yet shows "Not in a class yet"
 *     with nothing else. Once in a class, the usual not started / in progress / completed rule applies.
 *   - Everyone else on the list (stopped sharing, or not yet on v2) gets "Not sharing", so the report never tells
 *     whether they opened one.
 * - Seat courses: a row for each assigned seat, as on the dashboard, shown while the member shares (the v1 rule). A
 *   staff-only course is never a seat course, so no course is listed twice. The best quiz score is shown only for a
 *   member active on v2: v1 covered progress, completion and certificates, never quiz scores (owner review, 2 Jan 2027).
 * - Our own courses given from the plan (owner, 30 Dec 2026): a row only for each staff member the organization gave
 *   one to, while they share under the current consent, showing only progress, scores, completion and certificates
 *   from the day it was given (shown_from). A course a paid seat also covers for them is listed once, as the seat.
 * - "Not sharing" and "Not in a class yet" rows, and courses not opened, carry no progress, score, completion or
 *   certificate.
 *
 * Everything is read in a fixed number of queries, whatever the number of staff.
 */

type Transaction = <T>(work: (query: Query) => Promise<T>) => Promise<T>

export type ReportCounts = Record<ReportStatus, number> & { total: number }

export type TrainingReport = {
  rows: ReportRow[]
  /** Rows that match every filter (the page shows at most REPORT_PAGE_SIZE of them). */
  matching: number
  /** Rows by status for the course, vessel and rank filters (the status filter left out). */
  counts: ReportCounts
  page: number
  pageCount: number
  pageSize: number
  options: { courses: Array<{ id: string; title: string }>; vessels: string[]; ranks: string[] }
}

/**
 * The report rows of company $1, with consent versions $2 that share staff-only progress, before any filter. Each
 * enrolment's progress, best quiz score and certificate are read once for all rows (grouped), never per row.
 */
const REPORT_CTE = `
  with staff as (
    select learner.profile_id, learner.vessel, learner.rank,
           (learner.status = 'active' and learner.consent_version = any($2::text[])) as shares_staff_courses,
           (learner.status = 'active') as shares_seat_courses
    from public.company_training_learners learner
    where learner.company_id = $1::uuid and learner.status in ('active', 'withdrawn')
  ),
  staff_courses as (
    select course.id, course.title, (course.batch_mode = 'batches') as is_class
    from public.learning_courses course
    ${STAFF_COURSE_JOINS}
    where course.company_id = $1::uuid and ${STAFF_COURSE_LIVE_SQL}
  ),
  pairs as (
    -- Every staff member on the list, for every live staff-only course (an enrolment only while they share).
    select staff.profile_id, staff_course.id as course_id, staff_course.title as course_title, 'staff_only'::text as course_kind,
           staff.shares_staff_courses as sharing,
           case when staff.shares_staff_courses then enrollment.id end as enrollment_id,
           (staff.shares_staff_courses and staff_course.is_class and enrollment.batch_id is null
             and enrollment.status is distinct from 'completed' and enrollment.completed_at is null) as waiting_for_class,
           null::timestamptz as shown_from
    from staff
    cross join staff_courses staff_course
    left join public.learning_enrollments enrollment
      on enrollment.course_id = staff_course.id and enrollment.learner_id = staff.profile_id and enrollment.status in ('active', 'completed')
    union all
    select staff.profile_id, course.id, course.title, 'seat'::text,
           staff.shares_seat_courses,
           case when staff.shares_seat_courses then seat.enrollment_id end,
           false,
           null::timestamptz
    from public.company_training_seats seat
    inner join staff on staff.profile_id = seat.learner_id
    inner join public.learning_courses course on course.id = seat.course_id
    where seat.company_id = $1::uuid and seat.status = 'assigned' and course.staff_only = false
    union all
    -- Our own courses the organization gave from its plan (owner, 30 Dec 2026): only the staff it gave them to, and
    -- only what happened from the day it gave them (rule 3: someone who already had the course shows nothing older).
    -- Shown while the member shares under the current consent; a course a paid seat also covers is listed once.
    select staff.profile_id, course.id, course.title, 'included'::text,
           staff.shares_staff_courses,
           case when staff.shares_staff_courses then enrollment.id end,
           false,
           included.assigned_at
    from public.company_training_included_seats included
    inner join staff on staff.profile_id = included.learner_id
    inner join public.learning_courses course on course.id = included.course_id
    left join public.learning_enrollments enrollment
      on enrollment.course_id = included.course_id and enrollment.learner_id = included.learner_id
     and enrollment.status in ('active', 'completed')
    where included.company_id = $1::uuid and included.status = 'assigned'
      and not exists (
        select 1 from public.company_training_seats paid_seat
        where paid_seat.company_id = $1::uuid and paid_seat.status = 'assigned'
          and paid_seat.course_id = included.course_id and paid_seat.learner_id = included.learner_id
      )
  ),
  shared_enrollments as (
    select distinct pairs.enrollment_id, pairs.shown_from from pairs where pairs.enrollment_id is not null
  ),
  lesson_totals as (
    select section.course_id, count(*)::int as total
    from public.learning_course_sections section
    inner join public.learning_lessons lesson
      on lesson.section_id = section.id and lesson.is_published = true and lesson.removed_at is null
    where section.removed_at is null and section.course_id in (select pairs.course_id from pairs where pairs.enrollment_id is not null)
    group by section.course_id
  ),
  lessons_done as (
    select progress.enrollment_id, shared.shown_from, count(*)::int as done
    from public.learning_progress progress
    inner join shared_enrollments shared on shared.enrollment_id = progress.enrollment_id
    inner join public.learning_enrollments enrollment on enrollment.id = progress.enrollment_id
    inner join public.learning_lessons lesson
      on lesson.id = progress.lesson_id and lesson.is_published = true and lesson.removed_at is null
    inner join public.learning_course_sections section
      on section.id = lesson.section_id and section.removed_at is null and section.course_id = enrollment.course_id
    where progress.completed = true
      and (shared.shown_from is null or progress.completed_at >= shared.shown_from)
    group by progress.enrollment_id, shared.shown_from
  ),
  best_scores as (
    select attempt.enrollment_id, shared.shown_from, max(attempt.percentage)::int as best
    from public.learning_quiz_attempts attempt
    inner join shared_enrollments shared on shared.enrollment_id = attempt.enrollment_id
    where shared.shown_from is null or attempt.submitted_at >= shared.shown_from
    group by attempt.enrollment_id, shared.shown_from
  ),
  report as (
    select pairs.profile_id, pairs.course_id, pairs.course_title, pairs.course_kind, pairs.sharing,
           profile.full_name, staff.vessel, staff.rank,
           case
             when not pairs.sharing then 'not_sharing'
             when pairs.waiting_for_class then 'not_in_class'
             when pairs.shown_from is null and (enrollment.status = 'completed' or enrollment.completed_at is not null) then 'completed'
             when pairs.shown_from is not null and enrollment.completed_at >= pairs.shown_from then 'completed'
             when coalesce(lessons_done.done, 0) > 0 then 'in_progress'
             else 'not_started'
           end as status,
           -- Null (an empty cell) when there is nothing to show: not sharing, no class yet, or a staff-only course not opened.
           case
             when not pairs.sharing or pairs.waiting_for_class then null
             when pairs.course_kind in ('staff_only', 'included') and enrollment.id is null then null
             when pairs.shown_from is null and (enrollment.status = 'completed' or enrollment.completed_at is not null) then 100
             when pairs.shown_from is not null and enrollment.completed_at >= pairs.shown_from then 100
             when coalesce(lesson_totals.total, 0) = 0 then 0
             else least(100, round(100.0 * coalesce(lessons_done.done, 0) / lesson_totals.total))::int
           end as progress,
           -- Quiz scores only for staff active on the current consent (v2). The v1 consent (company-training-v1) never
           -- covered quiz scores, so a seat course row of a v1 member shows progress, completion and certificate only.
           case when staff.shares_staff_courses then best_scores.best end as best_quiz_score,
           case when pairs.shown_from is null or enrollment.completed_at >= pairs.shown_from then enrollment.completed_at end as completed_at,
           case when pairs.shown_from is null or certificate.issued_at >= pairs.shown_from then certificate.certificate_number end as certificate_number,
           case when pairs.shown_from is null or certificate.issued_at >= pairs.shown_from then certificate.expires_at end as certificate_expires_at
    from pairs
    inner join staff on staff.profile_id = pairs.profile_id
    inner join public.profiles profile on profile.id = pairs.profile_id
    left join public.learning_enrollments enrollment on enrollment.id = pairs.enrollment_id
    left join lesson_totals on lesson_totals.course_id = pairs.course_id and pairs.enrollment_id is not null
    left join lessons_done on lessons_done.enrollment_id = pairs.enrollment_id and lessons_done.shown_from is not distinct from pairs.shown_from
    left join best_scores on best_scores.enrollment_id = pairs.enrollment_id and best_scores.shown_from is not distinct from pairs.shown_from
    left join public.learning_certificates certificate on certificate.enrollment_id = pairs.enrollment_id
  )`

/** Filters $3 (course), $4 (vessel) and $5 (rank); with `status`, also $6 (status). */
function filterSql(status: boolean) {
  return `($3::uuid is null or report.course_id = $3::uuid)
    and ($4::text is null or report.vessel = $4::text)
    and ($5::text is null or report.rank = $5::text)
    ${status ? 'and ($6::text is null or report.status = $6::text)' : ''}`
}

const ORDER_SQL = 'order by lower(report.full_name), report.profile_id, lower(report.course_title), report.course_id'

const ROWS_SQL = `${REPORT_CTE}
  select report.* from report where ${filterSql(true)} ${ORDER_SQL}`

const PAGE_SQL = `${ROWS_SQL} limit $7 offset $8`

const COUNTS_SQL = `${REPORT_CTE}
  select report.status, count(*)::int as count from report where ${filterSql(false)} group by report.status`

const OPTIONS_SQL = `${REPORT_CTE}
  select 'course' as kind, pairs.course_id::text as value, min(pairs.course_title) as label from pairs group by pairs.course_id
  union all
  select 'vessel', staff.vessel, staff.vessel from staff where staff.vessel is not null group by staff.vessel
  union all
  select 'rank', staff.rank, staff.rank from staff where staff.rank is not null group by staff.rank`

function iso(value: unknown) {
  if (value === null || value === undefined) return null
  return new Date(value instanceof Date ? value.getTime() : String(value)).toISOString()
}

function numberOrNull(value: unknown) {
  return value === null || value === undefined ? null : Number(value)
}

function mapRow(row: QueryResultRow): ReportRow {
  const status = REPORT_STATUSES.some((entry) => entry.id === row.status) ? (row.status as ReportStatus) : 'not_sharing'
  // Nothing beyond the status for "Not sharing", "Not in a class yet" and a staff-only course not opened (progress null).
  const shown = status !== 'not_sharing' && status !== 'not_in_class' && row.progress !== null && row.progress !== undefined
  return {
    profileId: String(row.profile_id),
    name: String(row.full_name ?? '').trim() || 'Sea N Shore member',
    rank: row.rank ? String(row.rank) : null,
    vessel: row.vessel ? String(row.vessel) : null,
    courseId: String(row.course_id),
    courseTitle: String(row.course_title ?? ''),
    courseKind: row.course_kind === 'seat' ? 'seat' : row.course_kind === 'included' ? 'included' : 'staff_only',
    dueDate: null,
    status,
    progress: shown ? Math.max(0, Math.min(100, Number(row.progress ?? 0))) : null,
    bestQuizScore: shown ? numberOrNull(row.best_quiz_score) : null,
    completedAt: shown ? iso(row.completed_at) : null,
    certificateNumber: shown && row.certificate_number ? String(row.certificate_number) : null,
    certificateExpiresAt: shown ? iso(row.certificate_expires_at) : null,
  }
}

/** $1 to $5: the company, the sharing consent versions and the course, vessel and rank filters. */
function values(companyId: string, filters: ReportFilters) {
  return [companyId, [...STAFF_COURSE_CONSENT_VERSIONS], filters.courseId, filters.vessel, filters.rank]
}

export function createTrainingReportRepository(input: { query?: Query; transaction?: Transaction } = {}) {
  const query: Query = input.query ?? ((text, params) => databaseQuery<QueryResultRow>(text, params ? [...params] : undefined))
  const transaction: Transaction = input.transaction
    ?? (<T>(work: (query: Query) => Promise<T>) => withTransaction((client: DatabaseQueryClient) => work(async (text, params) => (await client.query(text, params ? [...params] : undefined)).rows)))

  /** One page of the report, the counts by status, and the filter choices. Training managers only. */
  async function report(actor: TrainingActor, companyId: string, filters: ReportFilters, page = 1): Promise<TrainingReport> {
    await loadTrainingCompany(query, actor, companyId, { manage: true })
    const pageSize = REPORT_PAGE_SIZE
    const [rows, countRows, optionRows] = await Promise.all([
      query(PAGE_SQL, [...values(companyId, filters), filters.status, pageSize, (page - 1) * pageSize]),
      query(COUNTS_SQL, values(companyId, filters)),
      query(OPTIONS_SQL, [companyId, [...STAFF_COURSE_CONSENT_VERSIONS]]),
    ])
    const counts: ReportCounts = { total: 0, not_started: 0, not_in_class: 0, in_progress: 0, completed: 0, not_sharing: 0 }
    for (const row of countRows) {
      const status = REPORT_STATUSES.find((entry) => entry.id === row.status)?.id
      if (!status) continue
      counts[status] = Number(row.count)
      counts.total += Number(row.count)
    }
    const matching = filters.status ? counts[filters.status] : counts.total
    const byLabel = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' })
    return {
      rows: rows.map(mapRow),
      matching,
      counts,
      page,
      pageCount: Math.max(1, Math.ceil(matching / pageSize)),
      pageSize,
      options: {
        courses: optionRows
          .filter((row) => row.kind === 'course')
          .map((row) => ({ id: String(row.value), title: String(row.label ?? '') }))
          .sort((a, b) => byLabel(a.title, b.title)),
        vessels: optionRows.filter((row) => row.kind === 'vessel').map((row) => String(row.value)).sort(byLabel),
        ranks: optionRows.filter((row) => row.kind === 'rank').map((row) => String(row.value)).sort(byLabel),
      },
    }
  }

  /**
   * Every row that matches the filters, as CSV. Audited as company_training.private_report_exported with the row
   * count only, in the same transaction as the read.
   */
  async function exportCsv(actor: TrainingActor, companyId: string, filters: ReportFilters) {
    return transaction(async (tx) => {
      await loadTrainingCompany(tx, actor, companyId, { manage: true })
      const rows = (await tx(ROWS_SQL, [...values(companyId, filters), filters.status])).map(mapRow)
      await tx(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1::uuid, 'company_training.private_report_exported', 'company', $2, $3::jsonb)`,
        [actor.actorId, companyId, JSON.stringify({ rows: rows.length })],
      )
      return trainingReportCsv(rows)
    })
  }

  return { report, exportCsv }
}

export const trainingReportRepository = createTrainingReportRepository()
