import type { QueryResultRow } from 'pg'
import { incidentCourseSql } from './course-categories'
import { courseOpenToNewLearnersSql } from './course-publication'

/**
 * Incidents (owner, 26 Dec): the incident rule in SQL, shared by the incident pages, the caption route and the proxy's
 * permanent redirects. No database client import: the caller passes its query (src/proxy.ts sets one), so this stays
 * light enough for the proxy.
 */

type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[] | { rows?: QueryResultRow[] }>

export const INCIDENT_FROM = `from public.learning_courses course
  left join public.learning_mentors mentor on mentor.id = course.mentor_id
  left join public.learning_mentor_applications application
    on application.id = mentor.application_id
   and application.user_id = mentor.user_id
  left join public.companies company on company.id = course.company_id`

/** A published, live incident open to anyone, written for the INCIDENT_FROM aliases (course, mentor, application, company). */
export function publishedIncidentSql() {
  return `course.revision_of_course_id is null
         and ${courseOpenToNewLearnersSql()}
         and ${incidentCourseSql('course')}`
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Whether a slug is a published incident. A malformed slug, or a failed or odd answer, is "no". */
export async function isPublishedIncidentSlugWith(query: Query, slug: string): Promise<boolean> {
  if (!SLUG.test(slug) || slug.length > 120) return false
  const result = await query(
    `select 1 as found
     ${INCIDENT_FROM}
     where course.slug = $1
       and ${publishedIncidentSql()}
     limit 1`,
    [slug],
  )
  const rows = Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : []
  return rows.length > 0
}
