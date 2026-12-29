import type { QueryResultRow } from 'pg'
import { query as databaseQuery, withTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { privateTrainingOpenSql } from '../course-publication'
import type { Query } from './company-access'
import type { StaffOnlyRefusal } from './private-training-rules'

/**
 * Company private training (owner, 29 Dec 2026), part 1: the "Staff only" setting on an organization's course.
 *
 * Only the organization's approved owners, administrators and learning managers change it, and only while a site admin
 * has private training switched on for the organization. A staff-only course must be free, and a course that already
 * has learners outside the course team cannot become staff only (it would cut off people who joined a public course).
 * A batch course (live classes) can be staff only too: training managers add their staff to its batches.
 * The setting lives on the live course row only: draft revisions don't copy it, so publishing changes never resets it.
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
}

const MANAGER_SQL = `exists (
  select 1 from public.company_members manager
  where manager.company_id = course.company_id
    and manager.user_id = $2::uuid
    and manager.approved_at is not null
    and manager.role::text in ('owner', 'administrator', 'lms_manager')
)`

export function createPrivateTrainingRepository(input: { query?: Query; transaction?: Transaction } = {}) {
  const query: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values ? [...values] : undefined))
  const transaction: Transaction = input.transaction ?? ((work) => withTransaction((client) => work(clientQuery(client))))

  /**
   * The panel on the course editor: shown to the organization's training managers for a live organization course,
   * when private training is on or the course is already staff only. Null for anyone or anything else.
   */
  async function staffOnlyPanel(actorId: string, courseId: string): Promise<StaffOnlyPanelState | null> {
    const rows = await query(
      `select course.id, course.staff_only, ${privateTrainingOpenSql('course.company_id')} as private_training_on
       from public.learning_courses course
       where course.id = $1::uuid
         and course.company_id is not null
         and course.revision_of_course_id is null
         and ${MANAGER_SQL}`,
      [courseId, actorId],
    )
    const row = rows[0]
    if (!row) return null
    const state = { courseId: String(row.id), staffOnly: row.staff_only === true, privateTrainingOn: row.private_training_on === true }
    return state.privateTrainingOn || state.staffOnly ? state : null
  }

  /** Turns "Staff only" on or off. Audited. Turning it off is always allowed: the course becomes a normal course. */
  async function setStaffOnly(actorId: string, courseId: string, staffOnly: boolean) {
    return transaction(async (tx) => {
      const rows = await tx(
        `select course.id, course.company_id, course.staff_only, course.price_minor,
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
      if (course.staff_only === staffOnly) return { changed: false }
      if (staffOnly) {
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
          [courseId, String(course.company_id)],
        )
        if (outsiders.length) throw new StaffOnlyError('staff_only_outside_runners', outsiders.map((row) => String(row.name)))
      }
      await tx(
        `update public.learning_courses
         set staff_only = $2, audience = case when $2 then 'staff' else 'everyone' end, updated_at = now()
         where id = $1::uuid`,
        [courseId, staffOnly],
      )
      await tx(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, 'course.staff_only_changed', 'course', $2, $3::jsonb)`,
        [actorId, courseId, JSON.stringify({ staffOnly, companyId: String(course.company_id) })],
      )
      return { changed: true }
    })
  }

  return { staffOnlyPanel, setStaffOnly }
}

export const privateTrainingRepository = createPrivateTrainingRepository()
