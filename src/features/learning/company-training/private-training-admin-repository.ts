import type { QueryResultRow } from 'pg'
import { query as databaseQuery, withTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { privateTrainingOpenSql } from '../course-publication'
import type { Query } from './company-access'
import { ActiveCourseLimitError, type PrivateTrainingLimits } from './private-training-admin-rules'
import { activeCoursesCountSql, createPrivateTrainingUsageRepository, type PrivateTrainingSettings, type PrivateTrainingUsage } from './private-training-usage'

/**
 * Company private training, part 5 (owner, 29 Dec 2026): a Sea N Shore platform administrator switches private
 * training on for one organization with its limits and end date, edits them, or switches it off. Every change is
 * audited as company.private_training_changed with the old and new values (numbers and dates only).
 *
 * Switching on needs the staff limit, the video hours limit and the end date (the database refuses enabled without
 * them, too); nothing fills them in. Switching off keeps the stored limits for the record; switching on again asks
 * for the three required values afresh.
 */

type Transaction = <T>(work: (query: Query) => Promise<T>) => Promise<T>

function clientQuery(client: DatabaseQueryClient): Query {
  return async (text, values) => (await client.query(text, values ? [...values] : undefined)).rows
}

export type PrivateTrainingAdminRefusal = 'admin_forbidden' | 'company_not_found' | 'private_training_already_on' | 'private_training_not_on'

export class PrivateTrainingAdminError extends Error {
  constructor(readonly code: PrivateTrainingAdminRefusal) {
    super(code)
    this.name = 'PrivateTrainingAdminError'
  }
}

export type PrivateTrainingAdminPanel = {
  companyId: string
  verified: boolean
  closed: boolean
  settings: PrivateTrainingSettings | null
  usage: PrivateTrainingUsage
}

type AuditValues = {
  enabled: boolean
  endsOn: string | null
  staffLimit: number | null
  videoHoursLimit: number | null
  activeCourseLimit: number | null
  dailyInviteLimit: number | null
}

/** The stored end (an instant) as the admin's date: the last day it is open, India time. */
const ENDS_ON_SQL = `to_char((private_training.ends_at at time zone 'Asia/Kolkata') - interval '1 microsecond', 'YYYY-MM-DD')`

/** The admin's end date as the stored end: private training stays open through that whole day, India time. */
export const END_OF_INDIA_DAY_SQL = (parameter: string) => `((${parameter}::date + 1)::timestamp at time zone 'Asia/Kolkata')`

function auditValues(row: QueryResultRow | undefined): AuditValues {
  if (!row) return { enabled: false, endsOn: null, staffLimit: null, videoHoursLimit: null, activeCourseLimit: null, dailyInviteLimit: null }
  const number = (value: unknown) => (value === null || value === undefined ? null : Number(value))
  return {
    enabled: row.enabled === true,
    endsOn: row.ends_on === null || row.ends_on === undefined ? null : String(row.ends_on),
    staffLimit: number(row.staff_limit),
    videoHoursLimit: number(row.video_hours_limit),
    activeCourseLimit: number(row.active_course_limit),
    dailyInviteLimit: number(row.daily_invite_limit),
  }
}

async function requireAdministrator(query: Query, adminId: string) {
  const rows = await query(
    `select true as allowed from public.user_roles where user_id = $1::uuid and role::text = 'administrator' limit 1`,
    [adminId],
  )
  if (!rows[0]) throw new PrivateTrainingAdminError('admin_forbidden')
}

export function createPrivateTrainingAdminRepository(input: { query?: Query; transaction?: Transaction } = {}) {
  const query: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values ? [...values] : undefined))
  const transaction: Transaction = input.transaction ?? ((work) => withTransaction((client) => work(clientQuery(client))))
  const usageRepository = createPrivateTrainingUsageRepository({ query })

  /** The admin section: the settings (or null when never set up) and every usage number. */
  async function panel(adminId: string, companyId: string): Promise<PrivateTrainingAdminPanel | null> {
    await requireAdministrator(query, adminId)
    const rows = await query(
      `select id, coalesce(is_verified, false) as verified, closed_at is not null as closed from public.companies where id = $1::uuid`,
      [companyId],
    )
    const company = rows[0]
    if (!company) return null
    const [settings, usage] = await Promise.all([usageRepository.settings(companyId), usageRepository.usage(companyId)])
    return { companyId, verified: company.verified === true, closed: company.closed === true, settings, usage }
  }

  /** Locks the organization's row (and its private training row, when there is one) and reads the current values. */
  async function lockCurrent(tx: Query, adminId: string, companyId: string) {
    await requireAdministrator(tx, adminId)
    const companies = await tx(`select id from public.companies where id = $1::uuid for update`, [companyId])
    if (!companies[0]) throw new PrivateTrainingAdminError('company_not_found')
    const rows = await tx(
      `select private_training.enabled, ${ENDS_ON_SQL} as ends_on, private_training.staff_limit,
              private_training.video_hours_limit, private_training.active_course_limit, private_training.daily_invite_limit
       from public.company_private_training private_training
       where private_training.company_id = $1::uuid
       for update`,
      [companyId],
    )
    return rows[0]
  }

  async function audit(tx: Query, adminId: string, companyId: string, change: 'switched_on' | 'updated' | 'switched_off', before: AuditValues, after: AuditValues) {
    await tx(
      `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
       values ($1, 'company.private_training_changed', 'company', $2, $3::jsonb)`,
      [adminId, companyId, JSON.stringify({ change, old: before, new: after })],
    )
  }

  function limitsValues(enabled: boolean, limits: PrivateTrainingLimits): AuditValues {
    return { enabled, endsOn: limits.endsOn, staffLimit: limits.staffLimit, videoHoursLimit: limits.videoHoursLimit, activeCourseLimit: limits.activeCourseLimit, dailyInviteLimit: limits.dailyInviteLimit }
  }

  /** Switches private training on with every limit and the end date the admin entered. */
  async function switchOn(adminId: string, companyId: string, limits: PrivateTrainingLimits) {
    return transaction(async (tx) => {
      const current = await lockCurrent(tx, adminId, companyId)
      if (current?.enabled === true) throw new PrivateTrainingAdminError('private_training_already_on')
      await tx(
        `insert into public.company_private_training as private_training
           (company_id, enabled, ends_at, staff_limit, video_hours_limit, active_course_limit, daily_invite_limit, updated_by, updated_at)
         values ($1::uuid, true, ${END_OF_INDIA_DAY_SQL('$2')}, $3, $4, $5, $6, $7::uuid, now())
         on conflict (company_id) do update set
           enabled = true, ends_at = excluded.ends_at, staff_limit = excluded.staff_limit,
           video_hours_limit = excluded.video_hours_limit, active_course_limit = excluded.active_course_limit,
           daily_invite_limit = excluded.daily_invite_limit, updated_by = excluded.updated_by, updated_at = now()`,
        [companyId, limits.endsOn, limits.staffLimit, limits.videoHoursLimit, limits.activeCourseLimit, limits.dailyInviteLimit, adminId],
      )
      await audit(tx, adminId, companyId, 'switched_on', auditValues(current), limitsValues(true, limits))
      return { changed: true }
    })
  }

  /** Changes the limits and the end date while private training is on. Lowering a limit never removes anything. */
  async function update(adminId: string, companyId: string, limits: PrivateTrainingLimits) {
    return transaction(async (tx) => {
      const current = await lockCurrent(tx, adminId, companyId)
      if (current?.enabled !== true) throw new PrivateTrainingAdminError('private_training_not_on')
      const before = auditValues(current)
      const after = limitsValues(true, limits)
      if (JSON.stringify(before) === JSON.stringify(after)) return { changed: false }
      await tx(
        `update public.company_private_training
         set ends_at = ${END_OF_INDIA_DAY_SQL('$2')}, staff_limit = $3, video_hours_limit = $4, active_course_limit = $5,
             daily_invite_limit = $6, updated_by = $7::uuid, updated_at = now()
         where company_id = $1::uuid`,
        [companyId, limits.endsOn, limits.staffLimit, limits.videoHoursLimit, limits.activeCourseLimit, limits.dailyInviteLimit, adminId],
      )
      await audit(tx, adminId, companyId, 'updated', before, after)
      return { changed: true }
    })
  }

  /**
   * Switches private training off: the organization's staff-only courses close for its staff and reminders stop (the
   * course rules read the switch). Courses, enrolments, progress and certificates are kept; the limits stay stored.
   */
  async function switchOff(adminId: string, companyId: string) {
    return transaction(async (tx) => {
      const current = await lockCurrent(tx, adminId, companyId)
      if (current?.enabled !== true) throw new PrivateTrainingAdminError('private_training_not_on')
      await tx(
        `update public.company_private_training set enabled = false, updated_by = $2::uuid, updated_at = now() where company_id = $1::uuid`,
        [companyId, adminId],
      )
      const before = auditValues(current)
      await audit(tx, adminId, companyId, 'switched_off', before, { ...before, enabled: false })
      return { changed: true }
    })
  }

  return { panel, switchOn, update, switchOff }
}

/**
 * The active course limit (owner, 29 Dec 2026), checked where a course actually becomes published: for an
 * organization with private training open, a publish that adds one more live published course is refused once the
 * organization has `active_course_limit` of them. Nothing is ever unpublished; a course already published (and changes
 * to it through a draft revision) is not a new course. Organizations without private training are never limited.
 *
 * Runs inside the publishing transaction and locks the organization's private training row, so two publishes at once
 * cannot both take the last place. Throws ActiveCourseLimitError.
 */
export async function assertActiveCourseRoom(tx: Query, courseId: string) {
  const rows = await tx(
    `select private_training.active_course_limit, course.status,
            ${activeCoursesCountSql('course.company_id')} as active_courses
     from public.learning_courses course
     join public.company_private_training private_training on private_training.company_id = course.company_id
     where course.id = $1::uuid
       and course.revision_of_course_id is null
       and ${privateTrainingOpenSql('course.company_id')}
     for update of private_training`,
    [courseId],
  )
  const row = rows[0]
  if (!row || row.status === 'published') return
  const limit = Number(row.active_course_limit)
  const active = Number(row.active_courses ?? 0)
  if (active >= limit) throw new ActiveCourseLimitError(active, limit)
}

export const privateTrainingAdminRepository = createPrivateTrainingAdminRepository()
