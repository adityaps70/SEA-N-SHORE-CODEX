import type { QueryResultRow } from 'pg'
import { query as databaseQuery, withTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { privateTrainingOpenSql } from '../course-publication'
import type { Query } from './company-access'
import { effectiveCourseAudience, type CourseAudience, type StaffOnlyRefusal } from './private-training-rules'

/**
 * Company private training (owner, 29 Dec 2026), part 1: the "Staff only" setting on an organization's course.
 *
 * Only the organization's approved owners, administrators and learning managers change it, and only while a site admin
 * has private training switched on for the organization. A staff-only course must be free, and a course that already
 * has learners outside the course team cannot become staff only (it would cut off people who joined a public course).
 * A batch course (live classes) can be staff only too: training managers add their staff to its batches.
 * The setting lives on the live course row only: draft revisions don't copy it, so publishing changes never resets it.
 *
 * Part 3c (owner, 29 Dec): the setting is the answer to "Who is this course for?", and a published staff-only course
 * becomes public only after Sea N Shore's review (public-review-repository.ts); until then it stays staff only.
 */

type Transaction = <T>(work: (query: Query) => Promise<T>) => Promise<T>

function clientQuery(client: DatabaseQueryClient): Query {
  return async (text, values) => (await client.query(text, values ? [...values] : undefined)).rows
}

export class StaffOnlyError extends Error {
  /** For 'staff_only_outside_runners': who must be removed from the course's classes first (shown to its managers). */
  constructor(readonly code: StaffOnlyRefusal | 'course_not_found', readonly names: string[] = []) {
    super(code)
    this.name = 'StaffOnlyError'
  }
}

export type StaffOnlyPanelState = {
  courseId: string
  staffOnly: boolean
  /** Private training is switched on for the course's organization (a site admin's setting). */
  privateTrainingOn: boolean
  /** The answer to "Who is this course for?"; null when it was never answered (courses made before the question). */
  audience: CourseAudience | null
  /** The organization asked Sea N Shore to make this staff-only course public; it stays staff only until approved. */
  publicReviewRequestedAt: string | null
  /** Published now or before: making it public needs Sea N Shore's review. */
  everPublished: boolean
  /** In review right now (first submission): it can't be made public until it is withdrawn or decided. */
  inReview: boolean
}

export type CourseAudienceChange = {
  changed: boolean
  /** Turning a published staff-only course public asked for Sea N Shore's review instead; it stays staff only. */
  publicReviewRequested?: true
}

const MANAGER_SQL = `exists (
  select 1 from public.company_members manager
  where manager.company_id = course.company_id
    and manager.user_id = $2::uuid
    and manager.approved_at is not null
    and manager.role::text in ('owner', 'administrator', 'lms_manager')
)`

/** Published now or at some point: such a course goes public only through Sea N Shore's review (owner, 29 Dec). */
export const EVER_PUBLISHED_SQL = `(course.published_at is not null or course.status in ('approved', 'published', 'archived'))`

function isoOrNull(value: unknown) {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export function createPrivateTrainingRepository(input: { query?: Query; transaction?: Transaction } = {}) {
  const query: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values ? [...values] : undefined))
  const transaction: Transaction = input.transaction ?? ((work) => withTransaction((client) => work(clientQuery(client))))

  /**
   * The panel on the course editor: shown to the organization's training managers for a live organization course,
   * when private training is on or the course is already staff only. Null for anyone or anything else.
   */
  async function staffOnlyPanel(actorId: string, courseId: string): Promise<StaffOnlyPanelState | null> {
    const rows = await query(
      `select course.id, course.staff_only, course.audience, course.public_review_requested_at, course.status,
              ${EVER_PUBLISHED_SQL} as ever_published,
              ${privateTrainingOpenSql('course.company_id')} as private_training_on
       from public.learning_courses course
       where course.id = $1::uuid
         and course.company_id is not null
         and course.revision_of_course_id is null
         and ${MANAGER_SQL}`,
      [courseId, actorId],
    )
    const row = rows[0]
    if (!row) return null
    const staffOnly = row.staff_only === true
    const state: StaffOnlyPanelState = {
      courseId: String(row.id),
      staffOnly,
      privateTrainingOn: row.private_training_on === true,
      audience: effectiveCourseAudience({ staffOnly, audience: row.audience as string | null }),
      publicReviewRequestedAt: isoOrNull(row.public_review_requested_at),
      everPublished: row.ever_published === true,
      inReview: row.status === 'submitted',
    }
    return state.privateTrainingOn || state.staffOnly ? state : null
  }

  /**
   * Answers "Who is this course for?" (the same thing as the "Staff only" setting). Audited.
   * - 'staff': private training must be on, the course free and without learners from outside the staff. Choosing it
   *   while a request to go public is waiting cancels that request.
   * - 'everyone': an unpublished draft switches at once. A staff-only course that is or was published asks Sea N
   *   Shore's review instead and stays staff only until it is approved (owner, 29 Dec). A staff-only course in its
   *   first review can't switch: it is withdrawn first, so the reviewer never approves a course whose audience changed.
   */
  async function setCourseAudience(actorId: string, courseId: string, audience: CourseAudience): Promise<CourseAudienceChange> {
    return transaction(async (tx) => {
      const rows = await tx(
        `select course.id, course.company_id, course.staff_only, course.audience, course.price_minor, course.status,
                course.public_review_requested_at,
                ${EVER_PUBLISHED_SQL} as ever_published,
                ${privateTrainingOpenSql('course.company_id')} as private_training_on,
                exists (
                  select 1 from public.learning_enrollments outside
                  where outside.course_id = course.id
                    and outside.enrollment_source <> 'admin'
                    and outside.status in ('active', 'completed')
                    -- The organization's own staff are not outside learners (a course made public again and back).
                    and not exists (
                      select 1 from public.company_training_learners staff
                      where staff.company_id = course.company_id
                        and staff.profile_id = outside.learner_id
                        and staff.status in ('active', 'withdrawn')
                    )
                ) as has_outside_learners
         from public.learning_courses course
         where course.id = $1::uuid
           and course.revision_of_course_id is null
           and ${MANAGER_SQL}
         for update of course`,
        [courseId, actorId],
      )
      const course = rows[0]
      if (!course) throw new StaffOnlyError('course_not_found')
      if (!course.company_id) throw new StaffOnlyError('staff_only_not_organization')
      const companyId = String(course.company_id)
      const staffOnly = course.staff_only === true
      const audit = (action: string, metadata: Record<string, unknown>) => tx(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, $2, 'course', $3, $4::jsonb)`,
        [actorId, action, courseId, JSON.stringify({ ...metadata, companyId })],
      )

      if (audience === 'staff') {
        if (staffOnly) {
          if (course.public_review_requested_at) {
            await tx(
              `update public.learning_courses
               set audience = 'staff', public_review_requested_at = null, public_review_requested_by = null, updated_at = now()
               where id = $1::uuid`,
              [courseId],
            )
            await audit('course.public_review_cancelled', {})
            return { changed: true }
          }
          if (course.audience === 'staff') return { changed: false }
          await tx(`update public.learning_courses set audience = 'staff', updated_at = now() where id = $1::uuid`, [courseId])
          await audit('course.staff_only_changed', { staffOnly: true, audience: 'staff' })
          return { changed: true }
        }
        if (course.private_training_on !== true) throw new StaffOnlyError('private_training_off')
        if (Number(course.price_minor ?? 0) !== 0) throw new StaffOnlyError('staff_only_paid')
        if (course.has_outside_learners === true) throw new StaffOnlyError('staff_only_outside_learners')
        // Owner, 29 Dec: only the organization's own team may run a class of a staff-only course.
        const outsiders = await tx(
          `select distinct coalesce(nullif(btrim(person.full_name), ''), 'A member without a name') as name
           from public.learning_course_batches batch
           inner join lateral (
             select batch.manager_profile_id as profile_id
             union
             select instructor.profile_id from public.learning_batch_instructors instructor where instructor.batch_id = batch.id
           ) runner on runner.profile_id is not null
           inner join public.profiles person on person.id = runner.profile_id
           where batch.course_id = $1::uuid
             and not exists (
               select 1 from public.company_members member
               where member.company_id = $2::uuid and member.user_id = runner.profile_id and member.approved_at is not null
             )
           order by 1`,
          [courseId, companyId],
        )
        if (outsiders.length) throw new StaffOnlyError('staff_only_outside_runners', outsiders.map((row) => String(row.name)))
        await tx(
          `update public.learning_courses set staff_only = true, audience = 'staff', updated_at = now() where id = $1::uuid`,
          [courseId],
        )
        await audit('course.staff_only_changed', { staffOnly: true, audience: 'staff' })
        return { changed: true }
      }

      if (!staffOnly) {
        if (course.audience === 'everyone') return { changed: false }
        await tx(`update public.learning_courses set audience = 'everyone', updated_at = now() where id = $1::uuid`, [courseId])
        await audit('course.staff_only_changed', { staffOnly: false, audience: 'everyone' })
        return { changed: true }
      }
      if (course.ever_published === true) {
        if (course.public_review_requested_at) return { changed: false, publicReviewRequested: true }
        await tx(
          `update public.learning_courses
           set public_review_requested_at = now(), public_review_requested_by = $2::uuid, updated_at = now()
           where id = $1::uuid`,
          [courseId, actorId],
        )
        await audit('course.public_review_requested', { status: String(course.status) })
        return { changed: false, publicReviewRequested: true }
      }
      if (course.status === 'submitted') throw new StaffOnlyError('audience_in_review')
      await tx(
        `update public.learning_courses set staff_only = false, audience = 'everyone', updated_at = now() where id = $1::uuid`,
        [courseId],
      )
      await audit('course.staff_only_changed', { staffOnly: false, audience: 'everyone' })
      return { changed: true }
    })
  }

  /** Turns "Staff only" on or off: the same as answering "Only our staff" or "Everyone on Sea N Shore". */
  async function setStaffOnly(actorId: string, courseId: string, staffOnly: boolean) {
    return setCourseAudience(actorId, courseId, staffOnly ? 'staff' : 'everyone')
  }

  /** Withdraws a request to make a staff-only course public. The course stays staff only. Audited. */
  async function cancelPublicReview(actorId: string, courseId: string) {
    return transaction(async (tx) => {
      const rows = await tx(
        `select course.id, course.company_id, course.public_review_requested_at
         from public.learning_courses course
         where course.id = $1::uuid
           and course.company_id is not null
           and course.revision_of_course_id is null
           and ${MANAGER_SQL}
         for update of course`,
        [courseId, actorId],
      )
      const course = rows[0]
      if (!course) throw new StaffOnlyError('course_not_found')
      if (!course.public_review_requested_at) return { changed: false }
      await tx(
        `update public.learning_courses
         set public_review_requested_at = null, public_review_requested_by = null, updated_at = now()
         where id = $1::uuid`,
        [courseId],
      )
      await tx(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, 'course.public_review_cancelled', 'course', $2, $3::jsonb)`,
        [actorId, courseId, JSON.stringify({ companyId: String(course.company_id) })],
      )
      return { changed: true }
    })
  }

  /** Of these organizations, the ones with private training open now (they are asked "Who is this course for?"). */
  async function privateTrainingOpenFor(companyIds: readonly string[]): Promise<Set<string>> {
    if (!companyIds.length) return new Set()
    const rows = await query(
      `select company.id
       from unnest($1::uuid[]) as company(id)
       where ${privateTrainingOpenSql('company.id')}`,
      [companyIds],
    )
    return new Set(rows.map((row) => String(row.id)))
  }

  return { staffOnlyPanel, setCourseAudience, setStaffOnly, cancelPublicReview, privateTrainingOpenFor }
}

export const privateTrainingRepository = createPrivateTrainingRepository()
