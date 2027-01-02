import type { QueryResultRow } from 'pg'
import { query as databaseQuery, withTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { privateTrainingOpenSql, publishedCourseVisibilitySql, staffCourseAccessSql } from '../course-publication'
import type { Query } from './company-access'
import { PRIVATE_TRAINING_CONSENT_VERSION, STAFF_CLASS_WAITING, STAFF_COURSE_CONSENT_VERSIONS } from './private-training-rules'

/**
 * Company private training (owner, 29 Dec 2026), the member's side: the staff-only courses of the organizations whose
 * staff list they are on, the one-time acceptance of consent v2, and starting a staff-only course.
 *
 * - Active staff and staff who stopped sharing ("Not sharing") keep access; removed staff have none.
 * - Everyone accepts v2 before they first open a staff-only course. Staff who accepted v1 accept v2 with one tap here;
 *   staff who stopped sharing under v1 need a new invitation (accepting again is sharing again).
 * - When private training is off or past its end date, the organization's staff courses are closed.
 * - Live classes (batch courses): staff do not start these themselves; a training manager adds them to a class from the
 *   staff list (course-roster-repository). My Learning shows their class once they are in one.
 */

type Transaction = <T>(work: (query: Query) => Promise<T>) => Promise<T>

function clientQuery(client: DatabaseQueryClient): Query {
  return async (text, values) => (await client.query(text, values ? [...values] : undefined)).rows
}

function iso(value: unknown) {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

export type StaffCourseState = 'not_started' | 'in_progress' | 'completed'

/** The class (batch) a member is in on a staff-only batch course. Dates are ISO; the time zone is the batch's. */
export type StaffCourseClass = {
  title: string
  startsAt: string
  endsAt: string | null
  timeZone: string
}

export type StaffCourse = {
  courseId: string
  slug: string
  title: string
  state: StaffCourseState
  /**
   * Live classes (29 Dec 2026): 'batches' when the course runs as dated classes. Staff cannot start such a course
   * themselves; until a training manager adds them to a class it shows "Your training manager will add you to a class".
   */
  batchMode: 'self_paced' | 'batches'
  /** The member's class on a batch course, once they are enrolled in one (null otherwise). */
  batch: StaffCourseClass | null
}

export type StaffTraining = {
  companyId: string
  companyName: string
  companySlug: string
  /** 'active' shares progress; 'withdrawn' is "Not sharing" (still opens the courses). */
  sharing: 'active' | 'withdrawn'
  /** False when private training is off or past its end date: "This training is closed". */
  open: boolean
  /** The member accepted only v1 and must accept v2 before opening a staff-only course. */
  needsNewConsent: boolean
  /** Accepting v2 is offered only to staff who still share; the others need a new invitation. */
  canAcceptNewConsent: boolean
  courses: StaffCourse[]
}

export type StaffCourseRefusal =
  | 'staff_course_not_found'
  | 'staff_training_closed'
  | 'staff_consent_needed'
  | 'staff_enrollment_revoked'
  | 'staff_course_class_only'

export class StaffCourseError extends Error {
  constructor(readonly code: StaffCourseRefusal | 'staff_member_not_found') {
    super(code)
    this.name = 'StaffCourseError'
  }
}

/** A published, live, not removed staff-only course (its organization verified and open). */
export const STAFF_COURSE_LIVE_SQL = `course.staff_only = true
  and course.revision_of_course_id is null
  and course.removed_at is null
  and ${publishedCourseVisibilitySql('course', 'mentor', 'application', 'company')}`

export const STAFF_COURSE_JOINS = `left join public.learning_mentors mentor on mentor.id = course.mentor_id
  left join public.learning_mentor_applications application on application.id = mentor.application_id and application.user_id = mentor.user_id
  left join public.companies company on company.id = course.company_id`

export function createStaffCoursesRepository(input: { query?: Query; transaction?: Transaction } = {}) {
  const query: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values ? [...values] : undefined))
  const transaction: Transaction = input.transaction ?? (<T>(work: (query: Query) => Promise<T>) => withTransaction((client) => work(clientQuery(client))))

  /** The organizations with staff-only courses whose staff list the member is on (not removed), with their courses. */
  async function staffTrainingForMember(profileId: string): Promise<StaffTraining[]> {
    const companies = await query(
      `select learner.company_id, company.name, company.slug, learner.status, learner.consent_version,
              ${privateTrainingOpenSql('learner.company_id')} as open
       from public.company_training_learners learner
       inner join public.companies company on company.id = learner.company_id
       where learner.profile_id = $1::uuid
         and learner.status in ('active', 'withdrawn')
         and exists (select 1 from public.learning_courses course ${STAFF_COURSE_JOINS}
                     where course.company_id = learner.company_id and ${STAFF_COURSE_LIVE_SQL})
       order by lower(company.name)`,
      [profileId],
    )
    if (!companies.length) return []
    const courses = await query(
      `select course.id, course.slug, course.title, course.company_id, course.batch_mode,
              enrollment.status as enrollment_status, enrollment.completed_at,
              class.title as class_title, class.starts_at as class_starts_at, class.ends_at as class_ends_at, class.time_zone as class_time_zone
       from public.learning_courses course
       ${STAFF_COURSE_JOINS}
       left join public.learning_enrollments enrollment on enrollment.course_id = course.id and enrollment.learner_id = $1::uuid
       left join public.learning_course_batches class
         on class.id = enrollment.batch_id and class.course_id = course.id and course.batch_mode = 'batches'
       where course.company_id = any($2::uuid[]) and ${STAFF_COURSE_LIVE_SQL}
       order by lower(course.title)`,
      [profileId, companies.map((row) => String(row.company_id))],
    )
    return companies.map((row) => {
      const companyId = String(row.company_id)
      const open = row.open === true
      const needsNewConsent = !STAFF_COURSE_CONSENT_VERSIONS.includes(String(row.consent_version) as (typeof STAFF_COURSE_CONSENT_VERSIONS)[number])
      return {
        companyId,
        companyName: String(row.name),
        companySlug: String(row.slug),
        sharing: row.status === 'withdrawn' ? 'withdrawn' : 'active',
        open,
        needsNewConsent,
        canAcceptNewConsent: needsNewConsent && row.status === 'active',
        courses: open
          ? courses
            .filter((course) => String(course.company_id) === companyId && course.enrollment_status !== 'revoked')
            .map((course): StaffCourse => ({
              courseId: String(course.id),
              slug: String(course.slug),
              title: String(course.title),
              state: course.completed_at || course.enrollment_status === 'completed'
                ? 'completed'
                : course.enrollment_status ? 'in_progress' : 'not_started',
              batchMode: course.batch_mode === 'batches' ? 'batches' : 'self_paced',
              batch: course.class_title
                ? {
                  title: String(course.class_title),
                  startsAt: iso(course.class_starts_at) ?? new Date(0).toISOString(),
                  endsAt: iso(course.class_ends_at),
                  timeZone: String(course.class_time_zone ?? 'Asia/Kolkata'),
                }
                : null,
            }))
          : [],
      } satisfies StaffTraining
    })
  }

  /**
   * Active staff who accepted v1 accept v2 (one tap). Accepting it again is harmless. Only while the organization's
   * private training is open: v2 is never recorded for an organization with it off or past its end date.
   */
  async function acceptNewConsent(profileId: string, companyId: string) {
    return transaction(async (tx) => {
      const [learner] = await tx(
        `select status, consent_version, ${privateTrainingOpenSql('$1::uuid')} as open from public.company_training_learners
         where company_id = $1::uuid and profile_id = $2::uuid for update`,
        [companyId, profileId],
      )
      if (!learner || learner.status !== 'active') throw new StaffCourseError('staff_member_not_found')
      if (learner.open !== true) throw new StaffCourseError('staff_training_closed')
      if (STAFF_COURSE_CONSENT_VERSIONS.includes(String(learner.consent_version) as (typeof STAFF_COURSE_CONSENT_VERSIONS)[number])) return { changed: false }
      await tx(
        `update public.company_training_learners set consent_version = $3, consented_at = now(), updated_at = now()
         where company_id = $1::uuid and profile_id = $2::uuid`,
        [companyId, profileId, PRIVATE_TRAINING_CONSENT_VERSION],
      )
      await tx(
        `insert into public.company_training_consent_events (company_id, profile_id, event, consent_version, source)
         values ($1::uuid, $2::uuid, 'granted', $3, 'my_learning')`,
        [companyId, profileId, PRIVATE_TRAINING_CONSENT_VERSION],
      )
      await tx(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1::uuid, 'company_training.consent_updated', 'company', $2, $3::jsonb)`,
        [profileId, companyId, JSON.stringify({ consentVersion: PRIVATE_TRAINING_CONSENT_VERSION })],
      )
      return { changed: true }
    })
  }

  /** Starts (or continues) a staff-only course: a free enrolment, only for someone the staff rule lets in. */
  async function startStaffCourse(profileId: string, courseId: string): Promise<{ slug: string; alreadyEnrolled: boolean }> {
    return transaction(async (tx) => {
      const [course] = await tx(
        `select course.id, course.slug, course.company_id, course.batch_mode,
                ${staffCourseAccessSql('course', '$2::uuid')} as allowed,
                ${privateTrainingOpenSql('course.company_id')} as open,
                (select learner.consent_version from public.company_training_learners learner
                  where learner.company_id = course.company_id and learner.profile_id = $2::uuid
                    and learner.status in ('active', 'withdrawn')) as consent_version
         from public.learning_courses course
         ${STAFF_COURSE_JOINS}
         where course.id = $1::uuid and ${STAFF_COURSE_LIVE_SQL}`,
        [courseId, profileId],
      )
      if (!course) throw new StaffCourseError('staff_course_not_found')
      if (course.allowed !== true) {
        if (course.consent_version == null) throw new StaffCourseError('staff_course_not_found')
        if (course.open !== true) throw new StaffCourseError('staff_training_closed')
        if (!STAFF_COURSE_CONSENT_VERSIONS.includes(String(course.consent_version) as (typeof STAFF_COURSE_CONSENT_VERSIONS)[number])) throw new StaffCourseError('staff_consent_needed')
        throw new StaffCourseError('staff_course_not_found')
      }
      const [existing] = await tx(
        `select status from public.learning_enrollments where course_id = $1::uuid and learner_id = $2::uuid`,
        [courseId, profileId],
      )
      if (existing?.status === 'revoked') throw new StaffCourseError('staff_enrollment_revoked')
      // Live classes: staff do not pick a class; their training manager adds them to one. Once added, Continue opens it.
      if (!existing && course.batch_mode !== 'self_paced') throw new StaffCourseError('staff_course_class_only')
      if (!existing) {
        await tx(
          `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at, created_at, updated_at)
           values ($1::uuid, $2::uuid, 'free', 'active', now(), now(), now())
           on conflict (course_id, learner_id) do nothing`,
          [courseId, profileId],
        )
      }
      return { slug: String(course.slug), alreadyEnrolled: Boolean(existing) }
    })
  }

  return { staffTrainingForMember, acceptNewConsent, startStaffCourse }
}

export const staffCoursesRepository = createStaffCoursesRepository()

export function staffCourseRefusalMessage(code: StaffCourseError['code']) {
  switch (code) {
    case 'staff_course_not_found':
      return 'This course is not available to you.'
    case 'staff_training_closed':
      return 'This training is closed.'
    case 'staff_consent_needed':
      return 'Accept the updated sharing terms in My Learning before you open this course.'
    case 'staff_enrollment_revoked':
      return 'Your access to this course has ended. Contact your organization.'
    case 'staff_member_not_found':
      return 'You are not on this organization’s staff list.'
    case 'staff_course_class_only':
      return STAFF_CLASS_WAITING
  }
}
