import type { QueryResultRow } from 'pg'
import { query as databaseQuery, withTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { BatchError, resolveEnrolmentBatch } from '../batches/batch-repository'
import { courseManagerAccessSql } from '../course-access'
import {
  courseOpenToNewLearnersSql,
  coursePublisherJoinsSql,
  includedCoursesOpenSql,
  PLATFORM_COURSES_SETTING_KEY,
  platformCoursesCompanyIdSql,
  privateTrainingOpenSql,
} from '../course-publication'
import { notifyEnrolled } from '../learning-notifications'
import { loadTrainingCompany, type Query, type TrainingActor } from './company-access'
import { reopenRevokedUnderIncludedSeats } from './included-seat-reopen'
import { INCLUDED_ASSIGN_MAX, INCLUDED_SWEEP_GRACE_DAYS, IncludedCourseError, type IncludedRefusal } from './included-courses-rules'
import { PRIVATE_TRAINING_CONSENT_VERSION, STAFF_COURSE_CONSENT_VERSIONS } from './private-training-rules'

/**
 * Private training, our own public courses free for staff (owner, 30 Dec 2026; migration 0135).
 *
 * - "Our own" organization is the site setting `platform_courses_company`; only a platform administrator sets or
 *   clears it, and every change is logged (old and new id only). Empty: nothing is included anywhere (rule 6).
 * - Per organization, `company_private_training.includes_platform_courses` (off by default), switched by a platform
 *   administrator and logged. It counts only while that organization's private training is open.
 * - Training managers give these courses to staff from the staff list: a free seat (company_training_included_seats),
 *   never a payment, order, invoice, seller earning or seat pack.
 * - Only our organization's public, published, live courses can be given (rule 1): never its staff-only courses,
 *   drafts, archived or removed courses, never another trainer's or organization's course.
 * - A person who already has the course (bought it, or any enrolment a free seat did not create) keeps it exactly as
 *   it is: the seat records no enrolment, and the company report shows the course only from the day it was given
 *   (rule 3). If their own access period ran out, the seat opens that enrolment again while it is open, without
 *   changing it. If we ended it (revoked: a refund, or their company paid seat moved on), it comes back under the free
 *   seat only (included-seat-reopen.ts); no payment or tax record is touched.
 * - Access is checked every time a course is opened (course-publication.ts includedEnrollmentAccessSql, rule 2). The
 *   sweep here only tidies seats up for the report, after INCLUDED_SWEEP_GRACE_DAYS.
 */

type Transaction = <T>(work: (query: Query) => Promise<T>) => Promise<T>

function clientQuery(client: DatabaseQueryClient): Query {
  return async (text, values) => (await client.query(text, values ? [...values] : undefined)).rows
}

function iso(value: unknown) {
  if (value === null || value === undefined) return null
  return new Date(value instanceof Date ? value.getTime() : String(value)).toISOString()
}

/** Rule 1: one of our organization's courses that can be given now. `courseAlias` joins coursePublisherJoinsSql(). */
export function includedCourseSql(courseAlias = 'course') {
  return `(${courseAlias}.company_id = ${platformCoursesCompanyIdSql()}
    and ${courseAlias}.revision_of_course_id is null
    and ${courseOpenToNewLearnersSql(courseAlias)})`
}

export type IncludedStaff = { profileId: string; name: string; detail: string | null }

export type IncludedCourseOption = {
  courseId: string
  title: string
  paid: boolean
  batches: Array<{ id: string; label: string }> | null
  /** Staff who already have this course from the organization (an assigned free seat). */
  givenTo: string[]
}

export type IncludedSeat = {
  seatId: string
  courseId: string
  courseTitle: string
  learner: IncludedStaff
  assignedAt: string
  /** True when the person already had the course themselves (rule 3): their own access, unchanged. */
  ownAccess: boolean
}

export type IncludedOverview = {
  /** Private training open, our courses included for this organization, and our own organization set. */
  open: boolean
  courses: IncludedCourseOption[]
  /** Staff on the list who accepted the current sharing terms: the people a course can be given to. */
  staff: IncludedStaff[]
  seats: IncludedSeat[]
}

export type IncludedOutcome =
  | { profileId: string; ok: true; seatId: string; enrollmentId: string | null; alreadyHad: boolean }
  | { profileId: string; ok: false; code: IncludedRefusal }

export type IncludedAdminState = {
  /** "Our own" organization: this one, another one, or none set. */
  platformCourses: 'this' | 'other' | 'none'
  /** The organization's switch; null when private training was never set up for it. */
  includesPlatformCourses: boolean | null
}

export type IncludedAdminRefusal = 'admin_forbidden' | 'company_not_found' | 'company_not_verified' | 'private_training_not_set_up'

export class IncludedAdminError extends Error {
  constructor(readonly code: IncludedAdminRefusal) {
    super(code)
    this.name = 'IncludedAdminError'
  }
}

async function requireAdministrator(query: Query, adminId: string) {
  const rows = await query(
    `select true as allowed from public.user_roles where user_id = $1::uuid and role::text = 'administrator' limit 1`,
    [adminId],
  )
  if (!rows[0]) throw new IncludedAdminError('admin_forbidden')
}

function staffDetail(row: QueryResultRow) {
  return [row.rank, row.vessel].filter(Boolean).map(String).join(' · ') || null
}

function storedCompanyId(value: unknown) {
  const parsed = typeof value === 'string' ? (() => { try { return JSON.parse(value) as unknown } catch { return null } })() : value
  const id = parsed && typeof parsed === 'object' ? (parsed as { companyId?: unknown }).companyId : null
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ? id : null
}

/** On the staff list, sharing, under the current consent: who a course can be given to. */
function staffActiveSql(consentParameter: string) {
  return `learner.status = 'active' and learner.consent_version = ${consentParameter}::text`
}

export function createIncludedCoursesRepository(input: { query?: Query; transaction?: Transaction } = {}) {
  const query: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values ? [...values] : undefined))
  const transaction: Transaction = input.transaction ?? ((work) => withTransaction((client) => work(clientQuery(client))))

  async function isOpen(run: Query, companyId: string) {
    const rows = await run(`select ${includedCoursesOpenSql('$1::uuid')} as open`, [companyId])
    return rows[0]?.open === true
  }

  /** The Crew view section: the courses that can be given, the staff they can go to, and the seats given. */
  async function overview(actor: TrainingActor, companyId: string): Promise<IncludedOverview> {
    await loadTrainingCompany(query, actor, companyId)
    const open = await isOpen(query, companyId)
    const seatRows = await query(
      `select seat.id, seat.course_id, course.title, seat.assigned_at, seat.enrollment_id, seat.learner_id,
              profile.full_name, learner.vessel, learner.rank
       from public.company_training_included_seats seat
       inner join public.learning_courses course on course.id = seat.course_id
       inner join public.profiles profile on profile.id = seat.learner_id
       left join public.company_training_learners learner on learner.company_id = seat.company_id and learner.profile_id = seat.learner_id
       where seat.company_id = $1::uuid and seat.status = 'assigned'
       order by lower(course.title), lower(profile.full_name), seat.id
       limit 2000`,
      [companyId],
    )
    const seats: IncludedSeat[] = seatRows.map((row) => ({
      seatId: String(row.id),
      courseId: String(row.course_id),
      courseTitle: String(row.title ?? ''),
      learner: { profileId: String(row.learner_id), name: String(row.full_name ?? '').trim() || 'Sea N Shore member', detail: staffDetail(row) },
      assignedAt: iso(row.assigned_at)!,
      ownAccess: row.enrollment_id === null || row.enrollment_id === undefined,
    }))
    if (!open) return { open, courses: [], staff: [], seats }

    const [courseRows, staffRows] = await Promise.all([
      query(
        `select course.id, course.title, course.batch_mode, (course.access_type = 'paid' and course.price_minor > 0) as paid
         from public.learning_courses course
         ${coursePublisherJoinsSql()}
         where ${includedCourseSql('course')}
         order by lower(course.title), course.id
         limit 500`,
      ),
      query(
        `select learner.profile_id, profile.full_name, learner.vessel, learner.rank
         from public.company_training_learners learner
         inner join public.profiles profile on profile.id = learner.profile_id
         where learner.company_id = $1::uuid and ${staffActiveSql('$2')}
         order by lower(profile.full_name), learner.profile_id
         limit 2000`,
        [companyId, PRIVATE_TRAINING_CONSENT_VERSION],
      ),
    ])
    const ids = courseRows.map((row) => String(row.id))
    const batchRows = ids.length
      ? await query(
          `select batch.id, batch.course_id, batch.title, batch.starts_at
           from public.learning_course_batches batch
           where batch.course_id = any($1::uuid[]) and batch.status in ('upcoming', 'running') and batch.enrolment_open = true
           order by batch.starts_at asc`,
          [ids],
        )
      : []
    const given = new Map<string, string[]>()
    for (const seat of seats) given.set(seat.courseId, [...(given.get(seat.courseId) ?? []), seat.learner.profileId])
    return {
      open,
      courses: courseRows.map((row) => {
        const courseId = String(row.id)
        return {
          courseId,
          title: String(row.title ?? ''),
          paid: row.paid === true,
          batches: row.batch_mode === 'batches'
            ? batchRows.filter((batch) => String(batch.course_id) === courseId).map((batch) => ({
                id: String(batch.id),
                label: `${String(batch.title)} · starts ${new Date(String(iso(batch.starts_at))).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}`,
              }))
            : null,
          givenTo: given.get(courseId) ?? [],
        }
      }),
      staff: staffRows.map((row) => ({ profileId: String(row.profile_id), name: String(row.full_name ?? '').trim() || 'Sea N Shore member', detail: staffDetail(row) })),
      seats,
    }
  }

  /** Why this person cannot be given this course, or null. Reads their enrolment (locked) for the next step. */
  async function learnerState(tx: Query, input: { companyId: string; courseId: string; profileId: string }) {
    const rows = await tx(
      `select
         exists (select 1 from public.company_training_learners learner
                 where learner.company_id = $1::uuid and learner.profile_id = $3::uuid and ${staffActiveSql('$4')}) as on_staff,
         ${courseManagerAccessSql('course', '$3::uuid')} as on_team,
         exists (select 1 from public.company_training_included_seats given
                 where given.company_id = $1::uuid and given.course_id = $2::uuid and given.learner_id = $3::uuid and given.status = 'assigned') as given
       from public.learning_courses course
       where course.id = $2::uuid`,
      [input.companyId, input.courseId, input.profileId, PRIVATE_TRAINING_CONSENT_VERSION],
    )
    const row = rows[0]
    if (!row || !row.on_staff) return { refusal: 'included_learner_not_staff' as const, enrollment: null }
    if (row.on_team) return { refusal: 'included_learner_is_course_team' as const, enrollment: null }
    if (row.given) return { refusal: 'included_already_given' as const, enrollment: null }
    const enrollments = await tx(
      `select enrollment.id, enrollment.status, enrollment.batch_id, enrollment.company_included_seat_id,
              (enrollment.access_expires_at is null or enrollment.access_expires_at > now()) as period_open,
              exists (select 1 from public.company_training_included_seats current_seat
                      where current_seat.id = enrollment.company_included_seat_id and current_seat.status = 'assigned') as seat_held
       from public.learning_enrollments enrollment
       where enrollment.course_id = $1::uuid and enrollment.learner_id = $2::uuid
       for update of enrollment`,
      [input.courseId, input.profileId],
    )
    return { refusal: null, enrollment: enrollments[0] ?? null }
  }

  async function insertSeat(tx: Query, input: { companyId: string; courseId: string; profileId: string; actorId: string; enrollmentId: string | null }) {
    const rows = await tx(
      `insert into public.company_training_included_seats (company_id, course_id, learner_id, enrollment_id, assigned_by)
       values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid)
       returning id`,
      [input.companyId, input.courseId, input.profileId, input.enrollmentId, input.actorId],
    )
    return String(rows[0]!.id)
  }

  async function batchFor(tx: Query, courseId: string, batchId: string | null) {
    try {
      const batch = await resolveEnrolmentBatch(tx, { courseId, batchId })
      return batch?.id ?? null
    } catch (error) {
      if (error instanceof BatchError) throw new IncludedCourseError(error.code === 'batch_required' ? 'included_batch_required' : 'included_batch_unavailable')
      throw error
    }
  }

  /** Gives one person the course. Throws IncludedCourseError for a refusal (the caller rolls back to its savepoint). */
  async function giveOne(tx: Query, input: { companyId: string; courseId: string; profileId: string; actorId: string; batchId: string | null }): Promise<IncludedOutcome> {
    const state = await learnerState(tx, input)
    if (state.refusal) throw new IncludedCourseError(state.refusal)
    const enrollment = state.enrollment
    const ok = (seatId: string, enrollmentId: string | null, alreadyHad: boolean): IncludedOutcome => ({ profileId: input.profileId, ok: true, seatId, enrollmentId, alreadyHad })

    if (!enrollment) {
      // A new enrolment, created by this free seat: no payment, order, invoice or earning anywhere.
      const batchId = await batchFor(tx, input.courseId, input.batchId)
      const seatId = await insertSeat(tx, { ...input, enrollmentId: null })
      const rows = await tx(
        `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at, enrolled_by, batch_id,
           company_included_seat_id, created_at, updated_at)
         values ($1::uuid, $2::uuid, 'trainer', 'active', now(), $3::uuid, $4::uuid, $5::uuid, now(), now())
         on conflict (course_id, learner_id) do nothing
         returning id`,
        [input.courseId, input.profileId, input.actorId, batchId, seatId],
      )
      if (!rows[0]) throw new IncludedCourseError('included_already_given')
      const enrollmentId = String(rows[0].id)
      await tx(`update public.company_training_included_seats set enrollment_id = $2::uuid, updated_at = now() where id = $1::uuid`, [seatId, enrollmentId])
      await notifyEnrolled(tx, { learnerId: input.profileId, courseId: input.courseId, enrollmentId, occasion: `company-included-${seatId}` }, { inTransaction: true })
      return ok(seatId, enrollmentId, false)
    }

    if (enrollment.status === 'revoked') {
      // Final rule (owner, 30 Dec 2026): an enrolment we ended (a refund, or the company paid seat that held it moved
      // on) comes back under this free seat only, as company paid seats let a revoked enrolment back in. Nothing from
      // the old purchase comes back, and no payment or tax record is touched (included-seat-reopen.ts).
      const batchId = enrollment.batch_id ? null : await batchFor(tx, input.courseId, input.batchId)
      const seatId = await insertSeat(tx, { ...input, enrollmentId: null })
      await reopenRevokedUnderIncludedSeats(tx, [String(enrollment.id)])
      if (batchId) await tx(`update public.learning_enrollments set batch_id = $2::uuid, updated_at = now() where id = $1::uuid`, [enrollment.id, batchId])
      await notifyEnrolled(tx, { learnerId: input.profileId, courseId: input.courseId, enrollmentId: String(enrollment.id), occasion: `company-included-${seatId}` }, { inTransaction: true })
      return ok(seatId, String(enrollment.id), false)
    }

    if (enrollment.company_included_seat_id) {
      // An enrolment an earlier free seat created. While another organization's seat still holds it, this seat opens
      // the course too but does not take the enrolment over.
      if (enrollment.seat_held === true) return ok(await insertSeat(tx, { ...input, enrollmentId: null }), null, false)
      const batchId = enrollment.batch_id ? null : await batchFor(tx, input.courseId, input.batchId)
      const seatId = await insertSeat(tx, { ...input, enrollmentId: String(enrollment.id) })
      await tx(
        `update public.learning_enrollments
         set company_included_seat_id = $2::uuid, batch_id = coalesce(batch_id, $3::uuid), updated_at = now()
         where id = $1::uuid`,
        [enrollment.id, seatId, batchId],
      )
      await notifyEnrolled(tx, { learnerId: input.profileId, courseId: input.courseId, enrollmentId: String(enrollment.id), occasion: `company-included-${seatId}` }, { inTransaction: true })
      return ok(seatId, String(enrollment.id), false)
    }

    // Rule 3: the person's own enrolment (bought, free, a paid company seat, team access) is never changed. An access
    // period that only ran out (change A, owner 30 Dec 2026) keeps its status: the seat records no enrolment, and the
    // shared access checks open their own enrolment again while this seat is open (includedSeatKeepsOwnEnrollmentOpenSql).
    // Their row, order and dates stay.
    const seatId = await insertSeat(tx, { ...input, enrollmentId: null })
    if (enrollment.period_open === true) return ok(seatId, null, true)
    await notifyEnrolled(tx, { learnerId: input.profileId, courseId: input.courseId, enrollmentId: String(enrollment.id), occasion: `company-included-${seatId}` }, { inTransaction: true })
    return ok(seatId, null, false)
  }

  /**
   * Gives the course to each chosen staff member. Training managers only; refused as a whole when our courses are not
   * included for the organization right now or the course is not one of them. One person's refusal does not stop
   * the others.
   */
  async function assign(actor: TrainingActor, companyId: string, request: { courseId: string; profileIds: string[]; batchId?: string | null }): Promise<IncludedOutcome[]> {
    return transaction(async (tx) => {
      await loadTrainingCompany(tx, actor, companyId, { manage: true, lock: true })
      if (!await isOpen(tx, companyId)) throw new IncludedCourseError('included_off')
      const course = (await tx(
        `select course.id from public.learning_courses course
         ${coursePublisherJoinsSql()}
         where course.id = $1::uuid and ${includedCourseSql('course')}`,
        [request.courseId],
      ))[0]
      if (!course) throw new IncludedCourseError('included_course_not_included')
      const outcomes: IncludedOutcome[] = []
      for (const profileId of [...new Set(request.profileIds)].slice(0, INCLUDED_ASSIGN_MAX)) {
        await tx('savepoint included_seat')
        try {
          outcomes.push(await giveOne(tx, { companyId, courseId: request.courseId, profileId, actorId: actor.actorId, batchId: request.batchId ?? null }))
          await tx('release savepoint included_seat')
        } catch (error) {
          await tx('rollback to savepoint included_seat')
          if (error instanceof IncludedCourseError) outcomes.push({ profileId, ok: false, code: error.code })
          else throw error
        }
      }
      const given = outcomes.filter((outcome) => outcome.ok).length
      if (given) {
        await tx(
          `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
           values ($1::uuid, 'company_training.included_courses_given', 'company', $2, $3::jsonb)`,
          [actor.actorId, companyId, JSON.stringify({ courseId: request.courseId, given, refused: outcomes.length - given })],
        )
      }
      return outcomes
    })
  }

  /** Takes a given course back from one person. A paid course closes for them at once; progress and certificates stay. */
  async function unassign(actor: TrainingActor, companyId: string, seatId: string) {
    return transaction(async (tx) => {
      await loadTrainingCompany(tx, actor, companyId, { manage: true, lock: true })
      const rows = await tx(
        `update public.company_training_included_seats
         set status = 'ended', ended_at = now(), ended_by = $3::uuid, end_reason = 'unassigned', updated_at = now()
         where id = $1::uuid and company_id = $2::uuid and status = 'assigned'
         returning course_id`,
        [seatId, companyId, actor.actorId],
      )
      if (!rows[0]) throw new IncludedCourseError('included_seat_not_found')
      await tx(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1::uuid, 'company_training.included_course_removed', 'company', $2, $3::jsonb)`,
        [actor.actorId, companyId, JSON.stringify({ courseId: String(rows[0].course_id), seatId })],
      )
      return { courseId: String(rows[0].course_id) }
    })
  }

  /** Admin › Organizations › (organization): "our own" organization and this organization's switch. */
  async function adminState(adminId: string, companyId: string): Promise<IncludedAdminState> {
    await requireAdministrator(query, adminId)
    const rows = await query(
      `select ${platformCoursesCompanyIdSql()} as platform_company_id,
              (select private_training.includes_platform_courses from public.company_private_training private_training
               where private_training.company_id = $1::uuid) as includes_platform_courses`,
      [companyId],
    )
    const platform = rows[0]?.platform_company_id ? String(rows[0].platform_company_id) : null
    const includes = rows[0]?.includes_platform_courses
    return {
      platformCourses: platform === null ? 'none' : platform === companyId ? 'this' : 'other',
      includesPlatformCourses: includes === null || includes === undefined ? null : includes === true,
    }
  }

  /**
   * Sets (a verified, open organization) or clears (null) "our own" organization (rule 6). Platform administrators
   * only, checked inside the write; logged as site_setting.updated with the old and new id, never a name.
   */
  async function setPlatformCoursesCompany(adminId: string, companyId: string | null) {
    return transaction(async (tx) => {
      await requireAdministrator(tx, adminId)
      if (companyId) {
        const company = (await tx(`select is_verified, closed_at from public.companies where id = $1::uuid`, [companyId]))[0]
        if (!company) throw new IncludedAdminError('company_not_found')
        if (company.is_verified !== true || company.closed_at) throw new IncludedAdminError('company_not_verified')
      }
      const current = (await tx(`select value from public.site_settings where key = $1 for update`, [PLATFORM_COURSES_SETTING_KEY]))[0]
      const previous = current ? storedCompanyId(current.value) : null
      if (previous === companyId) return { changed: false }
      const next = { companyId }
      await tx(
        `insert into public.site_settings (key, value, updated_by, updated_at)
         values ($1, $2::jsonb, $3::uuid, now())
         on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`,
        [PLATFORM_COURSES_SETTING_KEY, JSON.stringify(next), adminId],
      )
      await tx(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1::uuid, 'site_setting.updated', 'site_setting', $2, $3::jsonb)`,
        [adminId, PLATFORM_COURSES_SETTING_KEY, JSON.stringify({ key: PLATFORM_COURSES_SETTING_KEY, previous: { companyId: previous }, next })],
      )
      return { changed: true }
    })
  }

  /** The organization's "Sea N Shore's courses" switch. Platform administrators only; logged with the old and new value. */
  async function setIncludesPlatformCourses(adminId: string, companyId: string, on: boolean) {
    return transaction(async (tx) => {
      await requireAdministrator(tx, adminId)
      const rows = await tx(
        `select includes_platform_courses from public.company_private_training where company_id = $1::uuid for update`,
        [companyId],
      )
      if (!rows[0]) throw new IncludedAdminError('private_training_not_set_up')
      const before = rows[0].includes_platform_courses === true
      if (before === on) return { changed: false }
      await tx(
        `update public.company_private_training set includes_platform_courses = $2, updated_by = $3::uuid, updated_at = now() where company_id = $1::uuid`,
        [companyId, on, adminId],
      )
      await tx(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1::uuid, 'company.included_courses_changed', 'company', $2, $3::jsonb)`,
        [adminId, companyId, JSON.stringify({ old: before, new: on })],
      )
      return { changed: true }
    })
  }

  /**
   * Tidy-up (hourly, outbox worker): ends free seats whose reason has lasted INCLUDED_SWEEP_GRACE_DAYS, so the report
   * and the Crew view stop listing them. Access never waits for this. Reasons, first match wins: plan_ended (private
   * training switched off, past its end date, or the organization closed), switched_off (our courses no longer
   * included, or the course's organization is no longer "our own"), left_staff (no longer on the staff list under the
   * current consent). Returns how many seats ended, by reason (counts only).
   */
  async function sweep(now: Date = new Date()) {
    const versions = [...STAFF_COURSE_CONSENT_VERSIONS]
    const rows = await query(
      `with reasons as (
         select seat.id,
           case
             when not ${privateTrainingOpenSql('seat.company_id')} and (
               plan.company_id is null
               or (not plan.enabled and plan.updated_at < $1::timestamptz)
               or (plan.ends_at is not null and plan.ends_at < $1::timestamptz)
               or (company.closed_at is not null and company.closed_at < $1::timestamptz)
             ) then 'plan_ended'
             when (not coalesce(plan.includes_platform_courses, false) and plan.updated_at < $1::timestamptz)
               or (course.company_id is distinct from ${platformCoursesCompanyIdSql()} and coalesce(setting.updated_at, '-infinity'::timestamptz) < $1::timestamptz)
               then 'switched_off'
             when not exists (
               select 1 from public.company_training_learners staff
               where staff.company_id = seat.company_id and staff.profile_id = seat.learner_id
                 and staff.status in ('active', 'withdrawn') and staff.consent_version = any($2::text[])
             ) and coalesce((
               select coalesce(staff.removed_at, staff.updated_at) from public.company_training_learners staff
               where staff.company_id = seat.company_id and staff.profile_id = seat.learner_id
             ), '-infinity'::timestamptz) < $1::timestamptz then 'left_staff'
           end as reason
         from public.company_training_included_seats seat
         inner join public.learning_courses course on course.id = seat.course_id
         inner join public.companies company on company.id = seat.company_id
         left join public.company_private_training plan on plan.company_id = seat.company_id
         left join public.site_settings setting on setting.key = '${PLATFORM_COURSES_SETTING_KEY}'
         where seat.status = 'assigned'
       )
       update public.company_training_included_seats seat
       set status = 'ended', ended_at = now(), end_reason = reasons.reason, updated_at = now()
       from reasons
       where reasons.id = seat.id and reasons.reason is not null and seat.status = 'assigned'
       returning seat.end_reason`,
      [new Date(now.getTime() - INCLUDED_SWEEP_GRACE_DAYS * 86_400_000).toISOString(), versions],
    )
    const ended = { plan_ended: 0, switched_off: 0, left_staff: 0 }
    for (const row of rows) {
      const reason = String(row.end_reason) as keyof typeof ended
      if (reason in ended) ended[reason] += 1
    }
    return ended
  }

  return { overview, assign, unassign, adminState, setPlatformCoursesCompany, setIncludesPlatformCourses, sweep }
}

export const includedCoursesRepository = createIncludedCoursesRepository()

/** Hourly in the outbox worker. Quiet until migration 0135 has run (the table is missing before it). */
export const INCLUDED_SEAT_SWEEP_MS = 60 * 60 * 1000

export async function sweepIncludedSeats() {
  try {
    return { ok: true as const, ended: await includedCoursesRepository.sweep() }
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : ''
    if (code === '42P01' || code === '42703') return { ok: false as const, reason: 'tables_missing' as const }
    throw error
  }
}
