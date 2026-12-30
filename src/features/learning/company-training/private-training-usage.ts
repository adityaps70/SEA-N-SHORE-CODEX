import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { privateTrainingOpenSql } from '../course-publication'
import type { Query } from './company-access'
import { VideoHoursLimitError } from './private-training-rules'

/**
 * Company private training, part 4 (owner, 29 Dec 2026): one place for an organization's usage numbers, read against
 * the limits a site admin sets on public.company_private_training (migration 0134).
 *
 * - staffUsed: active and withdrawn staff plus unexpired pending invitations. The same count the invitation limit uses
 *   (crew-repository loadInviteLimits, part 3b): removed staff, and invitations that were accepted, declined, cancelled
 *   or have expired, never count.
 * - activeCourses: the organization's live published courses (staff only or not). Archived, removed and draft
 *   courses, and draft revisions of published ones, don't count.
 * - videoSeconds: converted video (learning_media_renditions.duration_seconds, known once MediaConvert has run) of
 *   the lesson videos and trailers of the organization's staff-only courses, their draft revisions included. Each
 *   stored file counts once, however many lessons or revisions use it. Removed lessons and sections don't count.
 * - viewingSeconds: watched time (learning_progress.watched_seconds) on the lessons of its staff-only courses, and on
 *   our own courses it gave its staff from the plan (through the enrolments those free seats created; owner, 30 Dec
 *   2026), in total and on lessons watched this month. Our own courses never count towards its active courses or
 *   video hours: those are the organization's own courses only. watched_seconds is a running total per learner and lesson with no
 *   monthly history, so "this month" is the whole watched time of every lesson someone watched this calendar month
 *   (UTC): an upper estimate, never an undercount.
 */

export type PrivateTrainingUsage = {
  staffUsed: number
  activeCourses: number
  videoSeconds: number
  viewingSeconds: { thisMonth: number; total: number }
}

export type PrivateTrainingSettings = {
  companyId: string
  enabled: boolean
  /** Switched on, before its end date, for a verified organization that is not closed (privateTrainingOpenSql). */
  open: boolean
  endsAt: string | null
  staffLimit: number | null
  videoHoursLimit: number | null
  activeCourseLimit: number
  dailyInviteLimit: number
  updatedAt: string | null
}

/**
 * The organization's staff-only courses: live courses marked staff only, and the draft revisions of those (a revision
 * carries the live course's setting; staff_only lives on the live row only). `$1` is the organization id.
 */
const STAFF_COURSES_SQL = `select course.id
  from public.learning_courses course
  left join public.learning_courses live on live.id = course.revision_of_course_id
  where coalesce(live.company_id, course.company_id) = $1::uuid
    and coalesce(live.staff_only, course.staff_only)`

/** Every video file (lesson videos and trailers) of the staff-only courses, with a lesson's own stated length. */
const STAFF_VIDEOS_SQL = `select lesson.asset_path as source_path, lesson.duration_seconds as stated_seconds
  from public.learning_course_sections section
  join public.learning_lessons lesson on lesson.section_id = section.id and lesson.removed_at is null
  where section.course_id in (${STAFF_COURSES_SQL})
    and section.removed_at is null
    and lesson.lesson_type = 'video'
    and lesson.asset_path is not null
  union all
  select course.trailer_path, null::integer
  from public.learning_courses course
  where course.id in (${STAFF_COURSES_SQL})
    and course.trailer_path is not null`

/**
 * Converted seconds, plus the stated length of videos still waiting for conversion (queued or processing): without
 * them, several uploads in a row would each see the same converted total and together pass the limit.
 */
const VIDEO_SECONDS_SQL = `with staff_videos as (${STAFF_VIDEOS_SQL}),
  sources as (
    select source_path, max(stated_seconds) as stated_seconds from staff_videos group by source_path
  )
  select
    coalesce(sum(rendition.duration_seconds) filter (where rendition.duration_seconds is not null), 0)::bigint as converted_seconds,
    coalesce(sum(sources.stated_seconds) filter (
      where rendition.duration_seconds is null and rendition.status in ('queued', 'processing')
    ), 0)::bigint as waiting_seconds
  from sources
  join public.learning_media_renditions rendition on rendition.source_path = sources.source_path`

/** The organization's live published courses (archived, removed, draft and draft revisions don't count). */
export function activeCoursesCountSql(companyIdExpression: string) {
  return `(select count(*)::int
    from public.learning_courses active_course
    where active_course.company_id = ${companyIdExpression}
      and active_course.revision_of_course_id is null
      and active_course.status = 'published'
      and active_course.removed_at is null)`
}

function asNumber(value: unknown) {
  const number = Number(value ?? 0)
  return Number.isFinite(number) ? number : 0
}

function nullableNumber(value: unknown) {
  return value === null || value === undefined ? null : Number(value)
}

function iso(value: unknown) {
  if (value === null || value === undefined) return null
  return value instanceof Date ? value.toISOString() : String(value)
}

export function createPrivateTrainingUsageRepository(input: { query?: Query } = {}) {
  const query: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values ? [...values] : undefined))

  async function staffUsed(companyId: string) {
    const rows = await query(
      `select
         (select count(*)::int from public.company_training_learners staff
           where staff.company_id = $1::uuid and staff.status in ('active', 'withdrawn'))
         + (select count(*)::int from public.company_training_invitations open_invitation
           where open_invitation.company_id = $1::uuid and open_invitation.status = 'pending' and open_invitation.expires_at > now()) as staff_used`,
      [companyId],
    )
    return asNumber(rows[0]?.staff_used)
  }

  async function activeCourses(companyId: string) {
    const rows = await query(`select ${activeCoursesCountSql('$1::uuid')} as active_courses`, [companyId])
    return asNumber(rows[0]?.active_courses)
  }

  async function videoSeconds(companyId: string) {
    const rows = await query(VIDEO_SECONDS_SQL, [companyId])
    return { converted: asNumber(rows[0]?.converted_seconds), waiting: asNumber(rows[0]?.waiting_seconds) }
  }

  async function viewingSeconds(companyId: string) {
    const rows = await query(
      `select
         coalesce(sum(progress.watched_seconds), 0)::bigint as total_seconds,
         coalesce(sum(progress.watched_seconds) filter (where progress.updated_at >= date_trunc('month', now())), 0)::bigint as month_seconds
       from public.learning_progress progress
       join public.learning_lessons lesson on lesson.id = progress.lesson_id
       join public.learning_course_sections section on section.id = lesson.section_id
       join public.learning_courses course on course.id = section.course_id
       where (
           course.company_id = $1::uuid
           and course.staff_only
           and course.revision_of_course_id is null
         )
         -- Our own courses the organization gave its staff from the plan (owner, 30 Dec 2026): watched time through
         -- the enrolments its free seats created counts too. Someone's own purchase never counts.
         or progress.enrollment_id in (
           select included.enrollment_id from public.company_training_included_seats included
           where included.company_id = $1::uuid and included.enrollment_id is not null
         )`,
      [companyId],
    )
    return { thisMonth: asNumber(rows[0]?.month_seconds), total: asNumber(rows[0]?.total_seconds) }
  }

  /** Every usage number for the organization (the admin usage view, part 5). */
  async function usage(companyId: string): Promise<PrivateTrainingUsage> {
    const [staff, courses, video, viewing] = await Promise.all([
      staffUsed(companyId),
      activeCourses(companyId),
      videoSeconds(companyId),
      viewingSeconds(companyId),
    ])
    return { staffUsed: staff, activeCourses: courses, videoSeconds: video.converted, viewingSeconds: viewing }
  }

  /** The organization's private training row, or null when a site admin never set it up. */
  async function settings(companyId: string): Promise<PrivateTrainingSettings | null> {
    const rows = await query(
      `select private_training.company_id, private_training.enabled, private_training.ends_at,
              private_training.staff_limit, private_training.video_hours_limit,
              private_training.active_course_limit, private_training.daily_invite_limit, private_training.updated_at,
              ${privateTrainingOpenSql('private_training.company_id')} as open
       from public.company_private_training private_training
       where private_training.company_id = $1::uuid`,
      [companyId],
    )
    const row = rows[0]
    if (!row) return null
    return {
      companyId: String(row.company_id),
      enabled: row.enabled === true,
      open: row.open === true,
      endsAt: iso(row.ends_at),
      staffLimit: nullableNumber(row.staff_limit),
      videoHoursLimit: nullableNumber(row.video_hours_limit),
      activeCourseLimit: asNumber(row.active_course_limit),
      dailyInviteLimit: asNumber(row.daily_invite_limit),
      updatedAt: iso(row.updated_at),
    }
  }

  /**
   * The video hours limit (owner, 29 Dec 2026), checked on the server before a NEW video file is attached to a course
   * (a lesson video or a trailer; files already in the course never come here). Only staff-only courses of an
   * organization with a video hours limit are checked; public courses and other organizations pass untouched.
   *
   * With the new file's length (the lesson's stated length, before conversion), refused when used + new would pass
   * the limit; without it, refused once used has reached the limit. "Used" is converted video plus the stated length
   * of videos still waiting for conversion. Throws VideoHoursLimitError.
   */
  async function assertVideoHoursRoom(courseId: string, newVideoSeconds: number | null = null) {
    const rows = await query(
      `select coalesce(live.company_id, course.company_id) as company_id,
              coalesce(live.staff_only, course.staff_only) as staff_only,
              private_training.video_hours_limit
       from public.learning_courses course
       left join public.learning_courses live on live.id = course.revision_of_course_id
       left join public.company_private_training private_training
         on private_training.company_id = coalesce(live.company_id, course.company_id)
       where course.id = $1::uuid`,
      [courseId],
    )
    const row = rows[0]
    if (!row || row.staff_only !== true || !row.company_id) return
    const limitHours = nullableNumber(row.video_hours_limit)
    if (limitHours === null) return
    const video = await videoSeconds(String(row.company_id))
    const used = video.converted + video.waiting
    const limitSeconds = limitHours * 3600
    const adding = newVideoSeconds && newVideoSeconds > 0 ? newVideoSeconds : 0
    const refused = adding > 0 ? used + adding > limitSeconds : used >= limitSeconds
    if (refused) throw new VideoHoursLimitError(used, limitHours)
  }

  return { usage, settings, staffUsed, activeCourses, videoSeconds, viewingSeconds, assertVideoHoursRoom }
}

export type PrivateTrainingUsageRepository = ReturnType<typeof createPrivateTrainingUsageRepository>

export const privateTrainingUsage = createPrivateTrainingUsageRepository()
