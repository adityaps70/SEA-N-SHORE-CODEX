import type { QueryResultRow } from 'pg'
import { privateTrainingOpenSql } from '../course-publication'

/**
 * Private training 3c (owner, 29 Dec 2026): checks run when an organization course is sent for review. Kept on its own
 * so other publishing rules can sit next to it without touching it.
 *
 * - "Who is this course for?" must be answered while the organization has private training on. A draft revision is
 *   checked against its live course, which holds the answer.
 * - A staff-only course must stay free, so changes to one can't send a price for review.
 */

type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

export type CourseAudienceCheckCode = 'course_audience_required' | 'course_staff_only_paid'

export class CourseAudienceCheckError extends Error {
  constructor(readonly code: CourseAudienceCheckCode) {
    super(code)
    this.name = 'CourseAudienceCheckError'
  }
}

export async function assertCourseAudienceReady(query: Query, courseId: string) {
  const rows = await query(
    `select live.staff_only, live.audience, course.price_minor,
            ${privateTrainingOpenSql('live.company_id')} as private_training_on
     from public.learning_courses course
     join public.learning_courses live on live.id = coalesce(course.revision_of_course_id, course.id)
     where course.id = $1::uuid
       and live.company_id is not null`,
    [courseId],
  )
  const row = rows[0]
  if (!row) return
  if (row.staff_only === true) {
    if (Number(row.price_minor ?? 0) !== 0) throw new CourseAudienceCheckError('course_staff_only_paid')
    return
  }
  if (row.private_training_on === true && row.audience !== 'everyone') {
    throw new CourseAudienceCheckError('course_audience_required')
  }
}
