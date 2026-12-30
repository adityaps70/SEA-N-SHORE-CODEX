import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { includedSeatOpenSql } from '../course-publication'

/**
 * Private training, our own courses given free from a plan (owner, 30 Dec 2026), change B: the app shows only free
 * recorded courses, so a paid (or live, or archived) course given this way opens on the website only. This answers
 * one question for the app's course, lesson and progress routes: does this member hold an open free seat for the
 * course with this slug (the same check every course open uses: seat, plan and its switch, our own organization,
 * staff list)? Read-only; takes the member's id, never a cookie session.
 */
type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

export function createIncludedCourseWebsiteCheck(input: { query?: Query } = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))
  return async function includedCourseOnWebsite(learnerId: string, slug: string): Promise<boolean> {
    const rows = await queryRows(
      `select exists (
         select 1 from public.learning_courses course
         where course.slug = $2 and course.revision_of_course_id is null
           and ${includedSeatOpenSql('course.id', '$1::uuid')}
       ) as open`,
      [learnerId, slug],
    )
    return rows[0]?.open === true
  }
}

export const includedCourseOnWebsite = createIncludedCourseWebsiteCheck()
