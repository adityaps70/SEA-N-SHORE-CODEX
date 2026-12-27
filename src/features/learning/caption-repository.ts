import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { courseOpenToNewLearnersSql, learnerCourseAccessSql } from './course-publication'
import { enrollmentAccessOpenSql, dripAnchorSql } from './course-access'
import { incidentCourseSql, notIncidentCourseSql } from './course-categories'

/**
 * Who may read a video's captions (learning round A, A7): a learner enrolled in the course once the
 * video is released to them, or anyone when the video is a free preview of a course open to new
 * learners. Checked in SQL; returns the caption file's storage path, or null.
 *
 * Incident Investigation is members only (owner, 26 Dec): any signed-in member reads the captions of a published video
 * of a published incident, with no enrolment step; signed out, never (not even with the lesson's "Free preview" flag
 * ticked). incidentCaptionPath is that incident rule alone, also used for the app's short-lived signed caption address
 * (incident-caption-link.ts). Real courses keep exactly their rules above.
 */

type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

const RELEASED_SQL = `(
  lesson.release_mode = 'immediate'
  or (lesson.release_mode = 'scheduled' and lesson.release_at <= now())
  or (lesson.release_mode = 'drip' and ${dripAnchorSql()} + make_interval(days => coalesce(lesson.drip_delay_days, 0)) <= now())
)`

const COURSE_JOINS = `inner join public.learning_course_sections section on section.id = lesson.section_id and section.removed_at is null
  inner join public.learning_courses course on course.id = section.course_id
  left join public.learning_mentors mentor on mentor.id = course.mentor_id
  left join public.learning_mentor_applications application
    on application.id = mentor.application_id and application.user_id = mentor.user_id
  left join public.companies company on company.id = course.company_id`

export function createCaptionRepository(input: { query?: Query } = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))

  async function captionPathForViewer(lessonId: string, viewerId: string | null): Promise<string | null> {
    if (viewerId) {
      const rows = await queryRows(
        `select lesson.caption_path
         from public.learning_lessons lesson
         ${COURSE_JOINS}
         inner join public.learning_enrollments enrollment
           on enrollment.course_id = course.id and enrollment.learner_id = $2 and enrollment.status in ('active', 'completed')
          and ${enrollmentAccessOpenSql()}
         where lesson.id = $1
           and lesson.lesson_type = 'video'
           and lesson.caption_path is not null
           and lesson.is_published = true
           and lesson.removed_at is null
           and ${learnerCourseAccessSql()}
           and ${RELEASED_SQL}
         limit 1`,
        [lessonId, viewerId],
      )
      if (rows[0]) return String(rows[0].caption_path)
      const incident = await incidentCaptionPath(lessonId)
      if (incident) return incident
    }
    const preview = await queryRows(
      `select lesson.caption_path
       from public.learning_lessons lesson
       ${COURSE_JOINS}
       where lesson.id = $1
         and lesson.lesson_type = 'video'
         and lesson.caption_path is not null
         and lesson.is_preview = true
         and ${notIncidentCourseSql('course')}
         and lesson.is_published = true
         and lesson.removed_at is null
         and course.revision_of_course_id is null
         and ${courseOpenToNewLearnersSql()}
       limit 1`,
      [lessonId],
    )
    return preview[0] ? String(preview[0].caption_path) : null
  }

  /**
   * The captions of a published video of a published incident (live, open to new learners), whoever asks: callers
   * check first that the request comes from a signed-in member or carries a valid signed address.
   */
  async function incidentCaptionPath(lessonId: string): Promise<string | null> {
    const rows = await queryRows(
      `select lesson.caption_path
       from public.learning_lessons lesson
       ${COURSE_JOINS}
       where lesson.id = $1
         and lesson.lesson_type = 'video'
         and lesson.caption_path is not null
         and lesson.is_published = true
         and lesson.removed_at is null
         and course.revision_of_course_id is null
         and ${courseOpenToNewLearnersSql()}
         and ${incidentCourseSql('course')}
       limit 1`,
      [lessonId],
    )
    return rows[0] ? String(rows[0].caption_path) : null
  }

  return { captionPathForViewer, incidentCaptionPath }
}

export const captionRepository = createCaptionRepository()
