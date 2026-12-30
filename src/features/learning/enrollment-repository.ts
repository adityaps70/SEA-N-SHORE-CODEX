import type { QueryResultRow } from 'pg'
import { query as databaseQuery, withTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { courseBatchMode, resolveEnrolmentBatch } from './batches/batch-repository'
import { courseOpenToNewLearnersSql, coursePublisherNameSql, effectiveAccessExpiresSql, includedEnrollmentAccessSql, learnerCourseAccessSql, publishedCourseVisibilitySql } from './course-publication'
import { notifyEnrolled } from './learning-notifications'

type EnrollmentQuery = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

type EnrollmentStatus = 'active' | 'completed' | 'revoked'
type EnrollmentSource = 'free' | 'purchase' | 'admin' | 'trainer'
type CourseLevel = 'beginner' | 'intermediate' | 'advanced' | 'all_levels'
type CourseFormat = 'recorded' | 'live_cohort' | 'hybrid'

type EnrollmentRow = QueryResultRow & {
  id: string
  status: string
  enrollment_source: string
  enrolled_at: string | Date
  completed_at: string | Date | null
  revoked_at: string | Date | null
  access_expires_at?: string | Date | null
}

type LearnerCourseRow = QueryResultRow & {
  enrollment_id: string
  enrollment_status: string
  enrolled_at: string | Date
  completed_at: string | Date | null
  access_expires_at?: string | Date | null
  course_id: string
  slug: string
  title: string
  subtitle: string | null
  category: string
  level: CourseLevel
  language: string
  thumbnail_path: string | null
  course_format: CourseFormat
  certificate_enabled: boolean
  mentor_name: string
  certificate_id: string | null
  certificate_verification_code: string | null
  total_lessons: string | number
  completed_lessons: string | number
  course_archived?: boolean | null
  last_activity_at?: string | Date | null
}

export type LearnerEnrollment = {
  enrollmentId: string
  status: EnrollmentStatus
  enrollmentSource: EnrollmentSource
  enrolledAt: string
  completedAt: string | null
  revokedAt: string | null
  /** Round C (C3): when time-limited access ends; null = lifetime. */
  accessExpiresAt: string | null
}

export type LearnerCourseEnrollment = {
  enrollmentId: string
  enrollmentStatus: 'active' | 'completed'
  enrolledAt: string
  completedAt: string | null
  /** When a time-limited plan's access ends (learning round C); null or absent = lifetime access. */
  accessExpiresAt?: string | null
  courseId: string
  slug: string
  title: string
  subtitle: string | null
  category: string
  level: CourseLevel
  language: string
  thumbnailPath: string | null
  courseFormat: CourseFormat
  certificateEnabled: boolean
  mentorName: string
  certificateId: string | null
  certificateVerificationCode: string | null
  totalLessons: number
  completedLessons: number
  progressPercent: number
  /** Round E (E7): the trainer archived or removed the course; the learner keeps access to what they had. */
  courseArchived?: boolean
  /** Round E (E7): the latest of the enrollment change and any lesson progress, for sorting by last activity. */
  lastActivityAt?: string | null
}

function isoDateTime(value: string | Date) {
  return value instanceof Date ? value.toISOString() : value
}

function nullableIsoDateTime(value: string | Date | null) {
  return value === null ? null : isoDateTime(value)
}

function asEnrollmentStatus(value: string): EnrollmentStatus {
  if (value === 'active' || value === 'completed' || value === 'revoked') return value
  throw new Error('enrollment_status_invalid')
}

function asEnrollmentSource(value: string): EnrollmentSource {
  if (value === 'free' || value === 'purchase' || value === 'admin' || value === 'trainer') return value
  throw new Error('enrollment_source_invalid')
}

function mapEnrollment(row: EnrollmentRow): LearnerEnrollment {
  return {
    enrollmentId: row.id,
    status: asEnrollmentStatus(row.status),
    enrollmentSource: asEnrollmentSource(row.enrollment_source),
    enrolledAt: isoDateTime(row.enrolled_at),
    completedAt: nullableIsoDateTime(row.completed_at),
    revokedAt: nullableIsoDateTime(row.revoked_at),
    accessExpiresAt: nullableIsoDateTime(row.access_expires_at ?? null),
  }
}

type EnrollmentTransaction = <T>(work: (query: EnrollmentQuery) => Promise<T>) => Promise<T>

function clientRows(client: DatabaseQueryClient): EnrollmentQuery {
  return async (text, values) => (await client.query(text, values ? [...values] : undefined)).rows
}

export function createEnrollmentRepository(input: { query?: EnrollmentQuery; transaction?: EnrollmentTransaction } = {}) {
  const queryRows: EnrollmentQuery = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))
  const transaction: EnrollmentTransaction = input.transaction
    ?? (input.query
      ? (<T>(work: (query: EnrollmentQuery) => Promise<T>) => work(queryRows))
      : (<T>(work: (query: EnrollmentQuery) => Promise<T>) => withTransaction((client) => work(clientRows(client)))))

  async function getLearnerEnrollment(learnerId: string, courseId: string): Promise<LearnerEnrollment | null> {
    const rows = await queryRows(
      `select
         enrollment.id,
         enrollment.status,
         enrollment.enrollment_source,
         enrollment.enrolled_at,
         enrollment.completed_at,
         enrollment.revoked_at,
         -- Change A (30 Dec 2026): a period that ran out reads as open while a free seat keeps it open.
         ${effectiveAccessExpiresSql('enrollment')} as access_expires_at
       from public.learning_enrollments enrollment
       where enrollment.learner_id = $1
         and enrollment.course_id = $2
         -- Private training (30 Dec 2026): a free seat's enrolment whose seat no longer opens this paid course is not
         -- the member's own: the course page offers it to buy, and buying makes it theirs.
         and ${includedEnrollmentAccessSql('enrollment')}
       limit 1`,
      [learnerId, courseId],
    ) as EnrollmentRow[]

    const row = rows[0]
    return row ? mapEnrollment(row) : null
  }

  /**
   * Round D: on a batch course the learner joins a chosen batch. The batch is locked and its seats counted in the same
   * transaction as the enrolment, so two learners can never take the last seat. A learner already on the course keeps
   * their batch.
   */
  /**
   * Round D: on a batch course the learner joins a chosen batch. The batch is locked and its seats counted in the same
   * transaction as the enrolment, so two learners can never take the last seat.
   */
  async function enrollFreeBatchCourse(learnerId: string, courseId: string, batchId: string | null) {
    return transaction(async (tx) => {
      const batch = await resolveEnrolmentBatch(tx, { courseId, batchId })
      const rows = await tx(
        `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at, batch_id, created_at, updated_at)
         select course.id, $1, 'free', 'active', now(), $3::uuid, now(), now()
         from public.learning_courses course
         left join public.learning_mentors mentor on mentor.id = course.mentor_id
         left join public.learning_mentor_applications application
           on application.id = mentor.application_id and application.user_id = mentor.user_id
         left join public.companies company on company.id = course.company_id
         where course.id = $2
           and ${courseOpenToNewLearnersSql()}
           and course.access_type = 'free'
           and course.price_minor = 0
         on conflict (course_id, learner_id) do nothing
         returning id, status, enrollment_source, enrolled_at, completed_at, revoked_at`,
        [learnerId, courseId, batch?.id ?? null],
      ) as EnrollmentRow[]
      const created = rows[0]
      if (!created) throw new Error('course_not_enrollable')
      const enrollment = mapEnrollment(created)
      await notifyEnrolled(tx, { learnerId, courseId, enrollmentId: enrollment.enrollmentId }, { inTransaction: true })
      return { enrollmentId: enrollment.enrollmentId, status: enrollment.status, enrolledAt: enrollment.enrolledAt, alreadyEnrolled: false }
    })
  }

  /** A self-paced course enrols straight away; a batch course (round D) into the chosen batch. */
  async function enrollFreeCourse(learnerId: string, courseId: string, batchId: string | null = null) {
    const rows = await queryRows(
      `insert into public.learning_enrollments (
         course_id,
         learner_id,
         enrollment_source,
         status,
         enrolled_at,
         created_at,
         updated_at
       )
       select
         course.id,
         $1,
         'free',
         'active',
         now(),
         now(),
         now()
       from public.learning_courses course
       left join public.learning_mentors mentor
         on mentor.id = course.mentor_id
       left join public.learning_mentor_applications application
         on application.id = mentor.application_id
        and application.user_id = mentor.user_id
       left join public.companies company
         on company.id = course.company_id
       where course.id = $2
         and ${courseOpenToNewLearnersSql()}
         and course.access_type = 'free'
         and course.price_minor = 0
         and course.batch_mode = 'self_paced'
       on conflict (course_id, learner_id) do nothing
       returning
         id,
         status,
         enrollment_source,
         enrolled_at,
         completed_at,
         revoked_at`,
      [learnerId, courseId],
    ) as EnrollmentRow[]

    const created = rows[0]
    if (created) {
      const enrollment = mapEnrollment(created)
      await notifyEnrolled(queryRows, { learnerId, courseId, enrollmentId: enrollment.enrollmentId }, { inTransaction: false })
      return {
        enrollmentId: enrollment.enrollmentId,
        status: enrollment.status,
        enrolledAt: enrollment.enrolledAt,
        alreadyEnrolled: false,
      }
    }

    const existing = await getLearnerEnrollment(learnerId, courseId)
    if (!existing) {
      if ((await courseBatchMode(queryRows, courseId)) === 'batches') return enrollFreeBatchCourse(learnerId, courseId, batchId)
      throw new Error('course_not_enrollable')
    }
    if (existing.status === 'revoked') throw new Error('enrollment_revoked')

    return {
      enrollmentId: existing.enrollmentId,
      status: existing.status,
      enrolledAt: existing.enrolledAt,
      alreadyEnrolled: true,
    }
  }

  /**
   * Course team access without buying (the course owner, its organization's learning
   * managers, platform admins): an enrollment with source 'admin'. The caller must
   * have checked the person's access. An existing enrollment is kept as it is; one
   * that was revoked (for example after a refund) is reopened as team access.
   */
  async function grantTeamAccess(learnerId: string, courseId: string) {
    const rows = await queryRows(
      `insert into public.learning_enrollments (
         course_id, learner_id, enrollment_source, status, enrolled_at, created_at, updated_at
       )
       select course.id, $1, 'admin', 'active', now(), now(), now()
       from public.learning_courses course
       left join public.learning_mentors mentor
         on mentor.id = course.mentor_id
       left join public.learning_mentor_applications application
         on application.id = mentor.application_id
        and application.user_id = mentor.user_id
       left join public.companies company
         on company.id = course.company_id
       where course.id = $2
         and ${publishedCourseVisibilitySql()}
       on conflict (course_id, learner_id) do update
         set enrollment_source = case when learning_enrollments.status = 'revoked' then 'admin' else learning_enrollments.enrollment_source end,
             payment_order_id = case when learning_enrollments.status = 'revoked' then null else learning_enrollments.payment_order_id end,
             revoked_at = null,
             status = case when learning_enrollments.status = 'revoked' then 'active' else learning_enrollments.status end,
             updated_at = now()
       returning
         id,
         status,
         enrollment_source,
         enrolled_at,
         completed_at,
         revoked_at`,
      [learnerId, courseId],
    ) as EnrollmentRow[]

    const row = rows[0]
    if (!row) throw new Error('course_not_enrollable')
    return mapEnrollment(row)
  }

  async function listLearnerEnrollments(learnerId: string): Promise<LearnerCourseEnrollment[]> {
    const rows = await queryRows(
      `select
         enrollment.id as enrollment_id,
         enrollment.status as enrollment_status,
         enrollment.enrolled_at,
         enrollment.completed_at,
         ${effectiveAccessExpiresSql('enrollment')} as access_expires_at,
         course.id as course_id,
         course.slug,
         course.title,
         course.subtitle,
         course.category,
         course.level,
         course.language,
         course.thumbnail_path,
         course.course_format,
         course.certificate_enabled,
         ${coursePublisherNameSql()} as mentor_name,
         certificate.id as certificate_id,
         certificate.verification_code as certificate_verification_code,
         count(distinct lesson.id)::bigint as total_lessons,
         count(distinct progress.lesson_id) filter (where progress.completed = true)::bigint as completed_lessons,
         (course.status = 'archived' or course.removed_at is not null) as course_archived,
         greatest(enrollment.updated_at, max(progress.updated_at)) as last_activity_at
       from public.learning_enrollments enrollment
       inner join public.learning_courses course
         on course.id = enrollment.course_id
       left join public.learning_mentors mentor
         on mentor.id = course.mentor_id
       left join public.learning_mentor_applications application
         on application.id = mentor.application_id
        and application.user_id = mentor.user_id
       left join public.companies company
         on company.id = course.company_id
       left join public.learning_course_sections section
         on section.course_id = course.id
       left join public.learning_lessons lesson
         on lesson.section_id = section.id
        -- Only published materials count, as in the course player (removed ones are unpublished).
        and lesson.is_published = true
       left join public.learning_progress progress
         on progress.enrollment_id = enrollment.id
        and progress.lesson_id = lesson.id
       left join public.learning_certificates certificate
         on certificate.enrollment_id = enrollment.id
        and certificate.learner_id = enrollment.learner_id
       where enrollment.learner_id = $1
         and enrollment.status in ('active', 'completed')
         and ${learnerCourseAccessSql()}
       group by
         enrollment.id,
         enrollment.status,
         enrollment.enrolled_at,
         enrollment.completed_at,
         enrollment.access_expires_at,
         enrollment.updated_at,
         course.id,
         course.status,
         course.removed_at,
         course.slug,
         course.title,
         course.subtitle,
         course.category,
         course.level,
         course.language,
         course.thumbnail_path,
         course.course_format,
         course.certificate_enabled,
         course.company_id,
         application.applicant_name,
         company.name,
         certificate.id,
         certificate.verification_code
       order by last_activity_at desc nulls last, enrollment.id desc`,
      [learnerId],
    ) as LearnerCourseRow[]

    return rows.map((row) => {
      const enrollmentStatus = asEnrollmentStatus(row.enrollment_status)
      if (enrollmentStatus === 'revoked') throw new Error('learner_enrollment_visibility_invalid')

      const totalLessons = Number(row.total_lessons)
      const completedLessons = Number(row.completed_lessons)
      const progressPercent = totalLessons > 0
        ? Math.round((completedLessons / totalLessons) * 100)
        : 0

      return {
        enrollmentId: row.enrollment_id,
        enrollmentStatus,
        enrolledAt: isoDateTime(row.enrolled_at),
        completedAt: nullableIsoDateTime(row.completed_at),
        accessExpiresAt: nullableIsoDateTime(row.access_expires_at ?? null),
        courseId: row.course_id,
        slug: row.slug,
        title: row.title,
        subtitle: row.subtitle,
        category: row.category,
        level: row.level,
        language: row.language,
        thumbnailPath: row.thumbnail_path,
        courseFormat: row.course_format,
        certificateEnabled: row.certificate_enabled,
        mentorName: row.mentor_name,
        certificateId: row.certificate_id,
        certificateVerificationCode: row.certificate_verification_code,
        totalLessons,
        completedLessons,
        progressPercent,
        courseArchived: row.course_archived === true,
        lastActivityAt: row.last_activity_at ? isoDateTime(row.last_activity_at) : null,
      }
    })
  }

  return {
    enrollFreeCourse,
    grantTeamAccess,
    getLearnerEnrollment,
    listLearnerEnrollments,
  }
}

export const enrollmentRepository = createEnrollmentRepository()
