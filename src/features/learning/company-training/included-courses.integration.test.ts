import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { createMobileLearn, type MobileLearnDependencies } from '@/features/mobile-api/learn'
import type { MarketplaceCourse } from '../marketplace-repository'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createCertificateRepository } from '../certificate-repository'
import { coursePaymentRepository } from '../course-payment-repository'
import { createEnrollmentRepository } from '../enrollment-repository'
import { createLearnerCourseRepository } from '../learner-course-repository'
import { createLearnerProgressRepository } from '../learner-progress-repository'
import { createActiveMentor, createAdministrator, createProfile, createPublishedCourse, type FixtureCourse } from '../learning-test-fixtures'
import { createIncludedCourseWebsiteCheck } from './included-course-website'
import { createIncludedCoursesRepository, IncludedAdminError } from './included-courses-repository'
import { INCLUDED_SWEEP_GRACE_DAYS } from './included-courses-rules'
import { createPrivateTrainingUsageRepository } from './private-training-usage'
import { PRIVATE_TRAINING_CONSENT_VERSION } from './private-training-rules'
import { createTrainingReportRepository } from './report-repository'
import { NO_REPORT_FILTERS } from './report-rules'
import { SeatError } from './seat-rules'

/**
 * Private training, our own public courses free for staff (owner, 30 Dec 2026; migration 0135), against a real
 * (PGlite) database: the owner's six rules, free seats without any payment record, access checked on every open
 * (never left to the sweep), the report from the day a course was given, and the usage numbers. Placeholder names only.
 */

let db: TestDatabase
let sequence = 0

beforeAll(async () => {
  db = await createTestDatabase()
}, 180_000)

afterAll(async () => {
  await db?.close()
})

const included = () => createIncludedCoursesRepository({ query: db.query, transaction: db.transaction })
const learner = () => createLearnerCourseRepository({ query: db.query })
const progress = () => createLearnerProgressRepository({ transaction: db.transaction })
const report = () => createTrainingReportRepository({ query: db.query, transaction: db.transaction })
const usage = () => createPrivateTrainingUsageRepository({ query: db.query })
const enrollments = () => createEnrollmentRepository({ query: db.query, transaction: db.transaction })

async function organization(options: { verified?: boolean } = {}) {
  sequence += 1
  const owner = await createProfile(db.query, 'Placeholder Org Owner')
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ($1, 'Placeholder Marine Org', $2, $3) returning id`,
    [`placeholder-included-${sequence}`, owner, options.verified ?? true],
  )
  const companyId = String(company!.id)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'owner', now())`, [companyId, owner])
  return { companyId, owner }
}

async function privateTraining(companyId: string, options: { enabled?: boolean; endsAt?: string; includes?: boolean } = {}) {
  await db.query(
    `insert into public.company_private_training (company_id, enabled, ends_at, staff_limit, video_hours_limit, includes_platform_courses)
     values ($1, $2, $3, 100, 25, $4)
     on conflict (company_id) do update set enabled = excluded.enabled, ends_at = excluded.ends_at,
       includes_platform_courses = excluded.includes_platform_courses`,
    [companyId, options.enabled ?? true, options.endsAt ?? new Date(Date.now() + 365 * 86_400_000).toISOString(), options.includes ?? true],
  )
}

/** One of "our own" organization's courses (the fixture course, moved to the organization). */
async function ourCourse(ourCompanyId: string, ourOwner: string, options: { priceMinor?: number; status?: string; staffOnly?: boolean; batches?: boolean } = {}) {
  const trainer = await createActiveMentor(db.query)
  const course = await createPublishedCourse(db.query, trainer, { priceMinor: options.priceMinor ?? 0 })
  await db.query(
    `update public.learning_courses
     set company_id = $2, mentor_id = null, created_by_user_id = $3, status = $4, staff_only = $5
     where id = $1`,
    [course.courseId, ourCompanyId, ourOwner, options.status ?? 'published', options.staffOnly ?? false],
  )
  return course
}

async function staff(companyId: string, status: 'active' | 'withdrawn' | 'removed' = 'active', consentVersion = PRIVATE_TRAINING_CONSENT_VERSION) {
  const profileId = await createProfile(db.query, 'Placeholder Crew Member')
  await db.query(
    `insert into public.company_training_learners (company_id, profile_id, status, consent_version, consented_at, withdrawn_at, removed_at)
     values ($1, $2, $3, $4, now(), case when $3 = 'withdrawn' then now() end, case when $3 = 'removed' then now() end)`,
    [companyId, profileId, status, consentVersion],
  )
  return profileId
}

/** Our organization, its admin, a customer organization on a plan with our courses included, and a staff member. */
async function setup(options: { priceMinor?: number } = {}) {
  const admin = await createAdministrator(db.query)
  const ours = await organization()
  await included().setPlatformCoursesCompany(admin, ours.companyId)
  const customer = await organization()
  await privateTraining(customer.companyId)
  const course = await ourCourse(ours.companyId, ours.owner, { priceMinor: options.priceMinor ?? 49_900 })
  const person = await staff(customer.companyId)
  const manager = { actorId: customer.owner }
  return { admin, ours, customer, course, person, manager }
}

async function give(manager: { actorId: string }, companyId: string, courseId: string, profileIds: string[]) {
  return included().assign(manager, companyId, { courseId, profileIds })
}

async function opens(profileId: string, course: FixtureCourse) {
  return (await learner().getLearnerCourse(profileId, course.slug)) !== null
}

/** The course loads with its lessons open (an expired own enrolment loads with every lesson closed). */
async function usable(profileId: string, course: FixtureCourse) {
  const loaded = await learner().getLearnerCourse(profileId, course.slug)
  return loaded !== null && loaded.accessExpired !== true
}

async function canRecord(profileId: string, course: FixtureCourse) {
  try {
    await progress().completeLesson(profileId, course.slug, course.lessons.intro!)
    return true
  } catch (error) {
    if (error instanceof Error && error.message === 'lesson_not_accessible') return false
    throw error
  }
}

async function seatOf(companyId: string, courseId: string, profileId: string) {
  const [row] = await db.query(
    `select id, status, enrollment_id, end_reason from public.company_training_included_seats
     where company_id = $1 and course_id = $2 and learner_id = $3 order by created_at desc limit 1`,
    [companyId, courseId, profileId],
  )
  return row
}

describe('rule 6: only a platform administrator sets our own organization; every change is logged; empty includes nothing', () => {
  it('refuses anyone else, stores and logs only ids, and logs every change and the clearing', async () => {
    const admin = await createAdministrator(db.query)
    const member = await createProfile(db.query, 'Placeholder Member')
    const first = await organization()
    const second = await organization()

    await expect(included().setPlatformCoursesCompany(member, first.companyId)).rejects.toMatchObject({ code: 'admin_forbidden' })
    await expect(included().setPlatformCoursesCompany(admin, first.companyId)).resolves.toEqual({ changed: true })
    await expect(included().setPlatformCoursesCompany(admin, first.companyId)).resolves.toEqual({ changed: false })
    await included().setPlatformCoursesCompany(admin, second.companyId)
    await expect(included().setPlatformCoursesCompany(member, null)).rejects.toBeInstanceOf(IncludedAdminError)
    await included().setPlatformCoursesCompany(admin, null)

    const audit = await db.query(
      `select actor_id, target_type, target_id, metadata from public.audit_events
       where action = 'site_setting.updated' and target_id = 'platform_courses_company' and actor_id = $1 order by created_at, id`,
      [admin],
    )
    expect(audit.map((row) => row.metadata)).toEqual([
      expect.objectContaining({ next: { companyId: first.companyId } }),
      { key: 'platform_courses_company', previous: { companyId: first.companyId }, next: { companyId: second.companyId } },
      { key: 'platform_courses_company', previous: { companyId: second.companyId }, next: { companyId: null } },
    ])
    expect(JSON.stringify(audit)).not.toContain('Placeholder')
    expect(audit.every((row) => row.actor_id === admin && row.target_type === 'site_setting')).toBe(true)
  }, 120_000)

  it('refuses an organization that is not verified', async () => {
    const admin = await createAdministrator(db.query)
    const unverified = await organization({ verified: false })
    await expect(included().setPlatformCoursesCompany(admin, unverified.companyId)).rejects.toMatchObject({ code: 'company_not_verified' })
  }, 120_000)

  it('includes nothing while the setting is empty, and closes courses already given when it is cleared', async () => {
    const { admin, ours, customer, course, person, manager } = await setup()
    await give(manager, customer.companyId, course.courseId, [person])
    expect(await opens(person, course)).toBe(true)

    await included().setPlatformCoursesCompany(admin, null)
    expect(await opens(person, course)).toBe(false)
    expect((await included().overview(manager, customer.companyId)).open).toBe(false)
    await expect(give(manager, customer.companyId, course.courseId, [await staff(customer.companyId)])).rejects.toMatchObject({ code: 'included_off' })

    await included().setPlatformCoursesCompany(admin, ours.companyId)
    expect(await opens(person, course)).toBe(true)
  }, 120_000)

  it('keeps the per-organization switch off by default; only an administrator changes it, logged with the old and new value', async () => {
    const admin = await createAdministrator(db.query)
    const ours = await organization()
    await included().setPlatformCoursesCompany(admin, ours.companyId)
    const customer = await organization()
    await db.query(
      `insert into public.company_private_training (company_id, enabled, ends_at, staff_limit, video_hours_limit) values ($1, true, now() + interval '1 year', 100, 25)`,
      [customer.companyId],
    )
    expect((await included().overview({ actorId: customer.owner }, customer.companyId)).open).toBe(false)
    expect(await included().adminState(admin, customer.companyId)).toEqual({ platformCourses: 'other', includesPlatformCourses: false })
    expect(await included().adminState(admin, ours.companyId)).toEqual({ platformCourses: 'this', includesPlatformCourses: null })

    await expect(included().setIncludesPlatformCourses(customer.owner, customer.companyId, true)).rejects.toMatchObject({ code: 'admin_forbidden' })
    await expect(included().setIncludesPlatformCourses(admin, ours.companyId, true)).rejects.toMatchObject({ code: 'private_training_not_set_up' })
    await included().setIncludesPlatformCourses(admin, customer.companyId, true)
    expect((await included().overview({ actorId: customer.owner }, customer.companyId)).open).toBe(true)
    await included().setIncludesPlatformCourses(admin, customer.companyId, false)

    const audit = await db.query(
      `select metadata from public.audit_events where action = 'company.included_courses_changed' and target_id = $1 order by created_at, id`,
      [customer.companyId],
    )
    expect(audit.map((row) => row.metadata)).toEqual([{ old: false, new: true }, { old: true, new: false }])
  }, 120_000)
})

describe('rule 1: only our public, published courses', () => {
  it('never gives our staff-only courses, drafts or archived courses, another trainer’s course or another organization’s course', async () => {
    const { ours, customer, course, person, manager } = await setup()
    const staffOnly = await ourCourse(ours.companyId, ours.owner, { priceMinor: 0, staffOnly: true })
    const draft = await ourCourse(ours.companyId, ours.owner, { status: 'draft', priceMinor: 49_900 })
    const archived = await ourCourse(ours.companyId, ours.owner, { status: 'archived', priceMinor: 49_900 })
    const trainerCourse = await createPublishedCourse(db.query, await createActiveMentor(db.query), { priceMinor: 49_900 })
    const other = await organization()
    const otherCourse = await ourCourse(other.companyId, other.owner, { priceMinor: 49_900 })

    for (const refused of [staffOnly, draft, archived, trainerCourse, otherCourse]) {
      await expect(give(manager, customer.companyId, refused.courseId, [person])).rejects.toMatchObject({ code: 'included_course_not_included' })
    }
    const overview = await included().overview(manager, customer.companyId)
    expect(overview.courses.map((item) => item.courseId)).toEqual([course.courseId])
    expect(overview.courses[0]).toMatchObject({ paid: true, givenTo: [] })
  }, 120_000)
})

describe('free seats: training managers give courses to staff, with no payment of any kind', () => {
  it('creates an enrolment and a seat, and no order, invoice, earning, seat pack or payment record', async () => {
    const { customer, course, person, manager } = await setup()
    const counts = async () => (await db.query(
      `select (select count(*) from public.course_payment_orders)::int as orders,
              (select count(*) from public.tax_invoices)::int as invoices,
              (select count(*) from public.seller_earnings)::int as earnings,
              (select count(*) from public.company_training_seats)::int as seats,
              (select count(*) from public.payment_audit_events)::int as payment_audit`,
    ))[0]
    const before = await counts()
    const [outcome] = await give(manager, customer.companyId, course.courseId, [person])
    expect(outcome).toMatchObject({ ok: true, alreadyHad: false })
    expect(await counts()).toEqual(before)

    const [enrollment] = await db.query(
      `select enrollment_source, status, payment_order_id, plan_id, access_expires_at, company_seat_id, company_included_seat_id
       from public.learning_enrollments where course_id = $1 and learner_id = $2`,
      [course.courseId, person],
    )
    const seat = await seatOf(customer.companyId, course.courseId, person)
    expect(enrollment).toMatchObject({ enrollment_source: 'trainer', status: 'active', payment_order_id: null, plan_id: null, access_expires_at: null, company_seat_id: null })
    expect(enrollment!.company_included_seat_id).toBe(seat!.id)
    expect(seat).toMatchObject({ status: 'assigned' })
    const [audit] = await db.query(`select metadata from public.audit_events where action = 'company_training.included_courses_given' and target_id = $1`, [customer.companyId])
    expect(audit!.metadata).toEqual({ courseId: course.courseId, given: 1, refused: 0 })
  }, 120_000)

  it('gives only to staff on the list who accepted the current terms, and only training managers can give', async () => {
    const { customer, course, manager } = await setup()
    const withdrawn = await staff(customer.companyId, 'withdrawn')
    const removed = await staff(customer.companyId, 'removed')
    const oldTerms = await staff(customer.companyId, 'active', 'company-training-v1')
    const outsider = await createProfile(db.query, 'Placeholder Member')
    const outcomes = await give(manager, customer.companyId, course.courseId, [withdrawn, removed, oldTerms, outsider])
    expect(outcomes.map((outcome) => (outcome.ok ? 'ok' : outcome.code))).toEqual(Array(4).fill('included_learner_not_staff'))

    const plainStaff = await staff(customer.companyId)
    await expect(give({ actorId: plainStaff }, customer.companyId, course.courseId, [plainStaff])).rejects.toBeInstanceOf(SeatError)
    const twice = await staff(customer.companyId)
    await give(manager, customer.companyId, course.courseId, [twice])
    expect((await give(manager, customer.companyId, course.courseId, [twice]))[0]).toMatchObject({ ok: false, code: 'included_already_given' })
  }, 120_000)
})

describe('rule 2: access is checked every time the course is opened, never left to the sweep', () => {
  it('closes a paid course at once when the plan is switched off or ends, and opens it again when the plan is back', async () => {
    const { customer, course, person, manager } = await setup()
    await give(manager, customer.companyId, course.courseId, [person])
    expect(await opens(person, course)).toBe(true)
    expect(await canRecord(person, course)).toBe(true)

    await privateTraining(customer.companyId, { enabled: false })
    expect(await opens(person, course)).toBe(false)
    expect(await canRecord(person, course)).toBe(false)
    await privateTraining(customer.companyId, { endsAt: new Date(Date.now() - 60_000).toISOString() })
    expect(await opens(person, course)).toBe(false)
    await privateTraining(customer.companyId)
    expect(await opens(person, course)).toBe(true)
    // The sweep never ran: the seat is still assigned.
    expect((await seatOf(customer.companyId, course.courseId, person))!.status).toBe('assigned')
  }, 120_000)

  it('closes it at once when our courses stop being included, when "our own" organization changes, or when the seat is taken back', async () => {
    const { admin, ours, customer, course, person, manager } = await setup()
    await give(manager, customer.companyId, course.courseId, [person])

    await privateTraining(customer.companyId, { includes: false })
    expect(await opens(person, course)).toBe(false)
    await privateTraining(customer.companyId)
    expect(await opens(person, course)).toBe(true)

    const another = await organization()
    await included().setPlatformCoursesCompany(admin, another.companyId)
    expect(await opens(person, course)).toBe(false)
    await included().setPlatformCoursesCompany(admin, ours.companyId)
    expect(await opens(person, course)).toBe(true)

    const seat = await seatOf(customer.companyId, course.courseId, person)
    await included().unassign(manager, customer.companyId, String(seat!.id))
    expect(await opens(person, course)).toBe(false)
    expect(await canRecord(person, course)).toBe(false)
    expect((await seatOf(customer.companyId, course.courseId, person))).toMatchObject({ status: 'ended', end_reason: 'unassigned' })
  }, 120_000)

  it('closes it at once when the person leaves the staff list; stopping sharing keeps it open', async () => {
    const { customer, course, manager } = await setup()
    const leaving = await staff(customer.companyId)
    const stopping = await staff(customer.companyId)
    await give(manager, customer.companyId, course.courseId, [leaving, stopping])

    await db.query(`update public.company_training_learners set status = 'withdrawn', withdrawn_at = now() where profile_id = $1`, [stopping])
    await db.query(`update public.company_training_learners set status = 'removed', removed_at = now() where profile_id = $1`, [leaving])
    expect(await opens(stopping, course)).toBe(true)
    expect(await opens(leaving, course)).toBe(false)
    expect((await seatOf(customer.companyId, course.courseId, leaving))!.status).toBe('assigned')
  }, 120_000)

  it('keeps a free course open as for any member, and keeps certificates, when the plan ends', async () => {
    const { ours, customer, person, manager } = await setup()
    const free = await ourCourse(ours.companyId, ours.owner, { priceMinor: 0 })
    const [outcome] = await give(manager, customer.companyId, free.courseId, [person])
    const enrollmentId = outcome!.ok ? outcome!.enrollmentId! : ''
    await db.query(
      `insert into public.learning_certificates (enrollment_id, course_id, learner_id, learner_name, course_title, mentor_name, completed_at)
       values ($1, $2, $3, 'Placeholder Crew Member', 'Fixture SIRE Readiness', 'Placeholder Marine Org', now())`,
      [enrollmentId, free.courseId, person],
    )
    await privateTraining(customer.companyId, { enabled: false })
    expect(await opens(person, free)).toBe(true)
    expect(await canRecord(person, free)).toBe(true)

    const paid = await ourCourse(ours.companyId, ours.owner, { priceMinor: 49_900 })
    await privateTraining(customer.companyId)
    const [paidOutcome] = await give(manager, customer.companyId, paid.courseId, [person])
    await db.query(
      `insert into public.learning_certificates (enrollment_id, course_id, learner_id, learner_name, course_title, mentor_name, completed_at)
       values ($1, $2, $3, 'Placeholder Crew Member', 'Fixture SIRE Readiness', 'Placeholder Marine Org', now())`,
      [paidOutcome!.ok ? paidOutcome!.enrollmentId : null, paid.courseId, person],
    )
    await privateTraining(customer.companyId, { enabled: false })
    expect(await opens(person, paid)).toBe(false)
    const certificates = createCertificateRepository({ query: db.query, transaction: db.transaction })
    expect((await certificates.listForLearner(person)).length).toBe(2)
  }, 120_000)
})

describe('rule 3: a course someone already has is never changed', () => {
  it('records the seat without an enrolment, leaves their purchase exactly as it was, and their access survives the plan', async () => {
    const { customer, course, person, manager } = await setup()
    const [bought] = await db.query(
      `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at)
       values ($1, $2, 'purchase', 'active', now() - interval '30 days') returning *`,
      [course.courseId, person],
    )
    const [outcome] = await give(manager, customer.companyId, course.courseId, [person])
    expect(outcome).toMatchObject({ ok: true, alreadyHad: true, enrollmentId: null })
    expect((await seatOf(customer.companyId, course.courseId, person))!.enrollment_id).toBeNull()
    const [after] = await db.query(`select * from public.learning_enrollments where id = $1`, [bought!.id])
    expect(after).toEqual(bought)

    await privateTraining(customer.companyId, { enabled: false })
    expect(await opens(person, course)).toBe(true)
    const seat = await seatOf(customer.companyId, course.courseId, person)
    await privateTraining(customer.companyId)
    await included().unassign(manager, customer.companyId, String(seat!.id))
    expect(await opens(person, course)).toBe(true)
    const [still] = await db.query(`select * from public.learning_enrollments where id = $1`, [bought!.id])
    expect(still).toEqual(bought)
  }, 120_000)

  it('change A: gives a course whose own access period ran out; it opens only while the seat is open, and their row never changes', async () => {
    const { admin, ours, customer, course, person, manager } = await setup()
    const [expired] = await db.query(
      `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at, access_expires_at)
       values ($1, $2, 'purchase', 'active', now() - interval '400 days', now() - interval '1 day') returning *`,
      [course.courseId, person],
    )
    const row = async () => (await db.query(`select * from public.learning_enrollments where id = $1`, [expired!.id]))[0]
    expect(await usable(person, course)).toBe(false)

    const [outcome] = await give(manager, customer.companyId, course.courseId, [person])
    expect(outcome).toMatchObject({ ok: true, enrollmentId: null, alreadyHad: false })
    expect(await seatOf(customer.companyId, course.courseId, person)).toMatchObject({ status: 'assigned', enrollment_id: null })
    expect(await usable(person, course)).toBe(true)
    expect((await learner().getLearnerCourse(person, course.slug))!.accessExpired).toBe(false)
    expect((await enrollments().getLearnerEnrollment(person, course.courseId))!.accessExpiresAt).toBeNull()
    // Progress continues on their own enrolment.
    expect(await canRecord(person, course)).toBe(true)
    const [recorded] = await db.query(`select enrollment_id from public.learning_progress where lesson_id = $1`, [course.lessons.intro])
    expect(recorded!.enrollment_id).toBe(expired!.id)
    // Their purchase, enrolment row and dates are unchanged (updated_at included).
    expect(await row()).toEqual(expired)

    // Closes when the seat ends, and again when the plan ends, the switch goes off, they leave the staff list or the
    // setting changes.
    const seat = await seatOf(customer.companyId, course.courseId, person)
    await included().unassign(manager, customer.companyId, String(seat!.id))
    expect(await usable(person, course)).toBe(false)
    expect(await canRecord(person, course)).toBe(false)
    expect((await learner().getLearnerCourse(person, course.slug))?.accessExpired ?? true).toBe(true)
    // Their own end date shows again once the seat no longer keeps it open.
    const shown = (await enrollments().getLearnerEnrollment(person, course.courseId))!.accessExpiresAt
    expect(Math.abs(Date.parse(shown!) - Date.parse(new Date(expired!.access_expires_at as string).toISOString()))).toBeLessThan(1000)

    await give(manager, customer.companyId, course.courseId, [person])
    expect(await usable(person, course)).toBe(true)
    await privateTraining(customer.companyId, { enabled: false })
    expect(await usable(person, course)).toBe(false)
    await privateTraining(customer.companyId, { includes: false })
    expect(await usable(person, course)).toBe(false)
    await privateTraining(customer.companyId)
    expect(await usable(person, course)).toBe(true)
    await included().setPlatformCoursesCompany(admin, null)
    expect(await usable(person, course)).toBe(false)
    await included().setPlatformCoursesCompany(admin, ours.companyId)
    expect(await usable(person, course)).toBe(true)
    await db.query(`update public.company_training_learners set status = 'removed', removed_at = now() where company_id = $1 and profile_id = $2`, [customer.companyId, person])
    expect(await usable(person, course)).toBe(false)

    expect(await row()).toEqual(expired)
  }, 120_000)

  it('change A: refuses when we removed their access (status revoked), and changes nothing', async () => {
    const { customer, course, person, manager } = await setup()
    const [removed] = await db.query(
      `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at, revoked_at)
       values ($1, $2, 'admin', 'revoked', now() - interval '40 days', now() - interval '2 days') returning *`,
      [course.courseId, person],
    )
    expect((await give(manager, customer.companyId, course.courseId, [person]))[0]).toMatchObject({ ok: false, code: 'included_enrollment_closed' })
    expect(await seatOf(customer.companyId, course.courseId, person)).toBeUndefined()
    expect(await usable(person, course)).toBe(false)
    expect((await db.query(`select * from public.learning_enrollments where id = $1`, [removed!.id]))[0]).toEqual(removed)
  }, 120_000)

  it('change A: refuses when they were refunded (the refund revokes the enrolment), even if the period had also run out', async () => {
    const { customer, course, person, manager } = await setup()
    const [order] = await db.query(
      `insert into public.course_payment_orders (course_id, profile_id, course_title, list_price_minor, amount_minor, currency, provider, status, paid_at, enrollment_confirmed_at)
       values ($1, $2, 'Fixture SIRE Readiness', 49900, 49900, 'INR', 'cashfree', 'paid', now() - interval '400 days', now() - interval '400 days')
       returning id`,
      [course.courseId, person],
    )
    await db.query(
      `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at, access_expires_at, payment_order_id)
       values ($1, $2, 'purchase', 'active', now() - interval '400 days', now() - interval '1 day', $3)`,
      [course.courseId, person, order!.id],
    )
    await db.transaction((query) => coursePaymentRepository.markOrderRefunded({ query: async (text: string, values?: unknown[]) => ({ rows: await query(text, values) }) } as never, String(order!.id)))
    const [refunded] = await db.query(`select * from public.learning_enrollments where payment_order_id = $1`, [order!.id])
    expect(refunded).toMatchObject({ status: 'revoked' })

    expect((await give(manager, customer.companyId, course.courseId, [person]))[0]).toMatchObject({ ok: false, code: 'included_enrollment_closed' })
    expect(await usable(person, course)).toBe(false)
    expect((await db.query(`select * from public.learning_enrollments where id = $1`, [refunded!.id]))[0]).toEqual(refunded)
  }, 120_000)

  it('change A: the report shows a person whose own access ran out only from the day the course was given', async () => {
    const { customer, course, person, manager } = await setup()
    const [expired] = await db.query(
      `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at, access_expires_at)
       values ($1, $2, 'purchase', 'active', now() - interval '400 days', now() - interval '1 day') returning id`,
      [course.courseId, person],
    )
    await db.query(
      `insert into public.learning_progress (enrollment_id, lesson_id, completed, completed_at, viewed_at) values ($1, $2, true, now() - interval '30 days', now() - interval '30 days')`,
      [expired!.id, course.lessons.intro],
    )
    await give(manager, customer.companyId, course.courseId, [person])
    const before = (await report().report(manager, customer.companyId, NO_REPORT_FILTERS)).rows.find((row) => row.profileId === person)
    expect(before).toMatchObject({ courseKind: 'included', status: 'not_started', progress: 0 })

    await progress().completeLesson(person, course.slug, course.lessons.checklist!)
    const after = (await report().report(manager, customer.companyId, NO_REPORT_FILTERS)).rows.find((row) => row.profileId === person)
    expect(after!.status).toBe('in_progress')
    expect(after!.progress).toBeGreaterThan(0)
  }, 120_000)

  it('shows the company their progress, scores, completion and certificate only from the day it gave the course', async () => {
    const { customer, course, manager } = await setup()
    const earlyLearner = await staff(customer.companyId)
    const finisher = await staff(customer.companyId)
    const [early] = await db.query(
      `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at)
       values ($1, $2, 'purchase', 'active', now() - interval '30 days') returning id`,
      [course.courseId, earlyLearner],
    )
    const [done] = await db.query(
      `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at, completed_at)
       values ($1, $2, 'purchase', 'completed', now() - interval '30 days', now() - interval '10 days') returning id`,
      [course.courseId, finisher],
    )
    for (const lesson of [course.lessons.intro, course.lessons.checklist]) {
      await db.query(
        `insert into public.learning_progress (enrollment_id, lesson_id, completed, completed_at, viewed_at) values ($1, $2, true, now() - interval '5 days', now() - interval '5 days')`,
        [early!.id, lesson],
      )
    }
    await db.query(
      `insert into public.learning_quiz_attempts (quiz_id, enrollment_id, learner_id, score, total_questions, percentage, pass_percentage, passed, attempt_number, submitted_at)
       values ($1, $2, $3, 1, 1, 100, 70, true, 1, now() - interval '5 days')`,
      [course.quiz!.quizId, early!.id, earlyLearner],
    )
    await db.query(
      `insert into public.learning_certificates (enrollment_id, course_id, learner_id, learner_name, course_title, mentor_name, completed_at, issued_at)
       values ($1, $2, $3, 'Placeholder Crew Member', 'Fixture SIRE Readiness', 'Placeholder Marine Org', now() - interval '10 days', now() - interval '10 days')`,
      [done!.id, course.courseId, finisher],
    )
    await give(manager, customer.companyId, course.courseId, [earlyLearner, finisher])

    const rows = (await report().report(manager, customer.companyId, NO_REPORT_FILTERS)).rows
    expect(rows.find((row) => row.profileId === earlyLearner)).toMatchObject({ courseKind: 'included', status: 'not_started', progress: 0, bestQuizScore: null })
    expect(rows.find((row) => row.profileId === finisher)).toMatchObject({ status: 'not_started', completedAt: null, certificateNumber: null })

    await db.query(
      `insert into public.learning_progress (enrollment_id, lesson_id, completed, completed_at, viewed_at) values ($1, $2, true, now(), now())`,
      [early!.id, course.lessons.wrapUp],
    )
    const later = (await report().report(manager, customer.companyId, NO_REPORT_FILTERS)).rows
    expect(later.find((row) => row.profileId === earlyLearner)).toMatchObject({ status: 'in_progress', progress: 17 })
  }, 120_000)
})

describe('rule 4: a course that becomes paid stays open to the people it was given to', () => {
  it('stays open while the plan is active and they stay on the staff list, and closes when the plan ends', async () => {
    const { ours, customer, person, manager } = await setup()
    const course = await ourCourse(ours.companyId, ours.owner, { priceMinor: 0 })
    await give(manager, customer.companyId, course.courseId, [person])
    await db.query(`update public.learning_courses set access_type = 'paid', price_minor = 49900 where id = $1`, [course.courseId])

    expect(await opens(person, course)).toBe(true)
    expect(await canRecord(person, course)).toBe(true)
    await privateTraining(customer.companyId, { enabled: false })
    expect(await opens(person, course)).toBe(false)
  }, 120_000)
})

describe('rule 5: people already given a course can finish it after we archive it', () => {
  it('keeps an archived course open to them while the plan is active, and gives it to nobody new', async () => {
    const { customer, course, person, manager } = await setup()
    await give(manager, customer.companyId, course.courseId, [person])
    await db.query(`update public.learning_courses set status = 'archived' where id = $1`, [course.courseId])

    expect(await opens(person, course)).toBe(true)
    expect(await canRecord(person, course)).toBe(true)
    await expect(give(manager, customer.companyId, course.courseId, [await staff(customer.companyId)])).rejects.toMatchObject({ code: 'included_course_not_included' })
    expect((await included().overview(manager, customer.companyId)).courses).toEqual([])
    await privateTraining(customer.companyId, { enabled: false })
    expect(await opens(person, course)).toBe(false)
  }, 120_000)
})

describe('after a free seat ends, the member can buy the course', () => {
  it('no longer counts as their enrolment on the course page once the paid course has closed for them', async () => {
    const { customer, course, person, manager } = await setup()
    await give(manager, customer.companyId, course.courseId, [person])
    expect(await enrollments().getLearnerEnrollment(person, course.courseId)).not.toBeNull()
    await privateTraining(customer.companyId, { enabled: false })
    expect(await enrollments().getLearnerEnrollment(person, course.courseId)).toBeNull()
  }, 120_000)
})

describe('the company report', () => {
  it('lists a given course only for the staff it was given to, in the counts, filters and CSV too', async () => {
    const { customer, course, person, manager } = await setup()
    const other = await staff(customer.companyId)
    await give(manager, customer.companyId, course.courseId, [person])

    const result = await report().report(manager, customer.companyId, { ...NO_REPORT_FILTERS, courseId: course.courseId })
    expect(result.rows.map((row) => row.profileId)).toEqual([person])
    expect(result.counts.total).toBe(1)
    expect(result.options.courses.map((item) => item.id)).toContain(course.courseId)
    expect((await report().report(manager, customer.companyId, NO_REPORT_FILTERS)).rows.some((row) => row.profileId === other)).toBe(false)
    const csv = await report().exportCsv(manager, customer.companyId, NO_REPORT_FILTERS)
    expect(csv.split('\n').filter(Boolean)).toHaveLength(2)
  }, 120_000)
})

describe('limits: viewing counts, our courses never count as the organization’s courses or video hours', () => {
  it('adds watched time through its free seats to viewing hours only', async () => {
    const { customer, course, person, manager } = await setup()
    const buyer = await staff(customer.companyId)
    const [own] = await db.query(
      `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at) values ($1, $2, 'purchase', 'active', now()) returning id`,
      [course.courseId, buyer],
    )
    const before = await usage().usage(customer.companyId)
    const [outcome] = await give(manager, customer.companyId, course.courseId, [person, buyer])
    await db.query(
      `insert into public.learning_progress (enrollment_id, lesson_id, completed, watched_seconds, viewed_at) values ($1, $2, false, 300, now())`,
      [outcome!.ok ? outcome!.enrollmentId : null, course.lessons.video],
    )
    await db.query(
      `insert into public.learning_progress (enrollment_id, lesson_id, completed, watched_seconds, viewed_at) values ($1, $2, false, 200, now())`,
      [own!.id, course.lessons.video],
    )
    const after = await usage().usage(customer.companyId)
    expect(after.viewingSeconds.total - before.viewingSeconds.total).toBe(300)
    expect(after.activeCourses).toBe(before.activeCourses)
    expect(after.videoSeconds).toBe(before.videoSeconds)
  }, 120_000)
})

describe('the tidy-up sweep', () => {
  it('ends seats only after the grace period, with the reason, and never touches enrolments', async () => {
    const { customer, course, manager } = await setup()
    const leaver = await staff(customer.companyId)
    const stayer = await staff(customer.companyId)
    await give(manager, customer.companyId, course.courseId, [leaver, stayer])
    await db.query(`update public.company_training_learners set status = 'removed', removed_at = now() where profile_id = $1`, [leaver])

    expect(await included().sweep()).toMatchObject({ left_staff: 0 })
    const later = new Date(Date.now() + (INCLUDED_SWEEP_GRACE_DAYS + 1) * 86_400_000)
    const ended = await included().sweep(later)
    expect(ended.left_staff).toBeGreaterThanOrEqual(1)
    expect(await seatOf(customer.companyId, course.courseId, leaver)).toMatchObject({ status: 'ended', end_reason: 'left_staff' })
    expect((await seatOf(customer.companyId, course.courseId, stayer))!.status).toBe('assigned')

    await privateTraining(customer.companyId, { enabled: false })
    await included().sweep(later)
    expect(await seatOf(customer.companyId, course.courseId, stayer)).toMatchObject({ status: 'ended', end_reason: 'plan_ended' })
    const [enrollment] = await db.query(`select status from public.learning_enrollments where course_id = $1 and learner_id = $2`, [course.courseId, stayer])
    expect(enrollment!.status).toBe('active')
  }, 120_000)
})

describe('the mobile app’s lesson route follows the same access (Bearer user, the website’s learner course)', () => {
  /** The app's learn API with the real learner course read; the catalogue entry is a stub that says "free, recorded". */
  function app(slug: string, listed: { accessType: 'free' | 'paid'; priceMinor: number } = { accessType: 'free', priceMinor: 0 }) {
    const entry = {
      id: 'placeholder', mentorId: null, mentorName: 'Placeholder', slug, title: 'Placeholder Course', subtitle: null, description: '',
      category: 'Safety', level: 'beginner', language: 'English', thumbnailPath: null, trailerPath: null, learningOutcomes: [],
      requirements: [], targetAudience: [], certificateEnabled: true, courseFormat: 'recorded', ...listed,
      currency: 'INR', publishedAt: new Date().toISOString(),
    } as unknown as MarketplaceCourse
    const deps = {
      getPublishedCourseBySlug: vi.fn(async (value: string) => (value === slug ? entry : null)),
      getLearnerCourse: (learnerId: string, value: string) => learner().getLearnerCourse(learnerId, value),
      readUrl: vi.fn(async () => 'https://media.example/placeholder'),
      siteOrigin: () => 'https://placeholder.example',
      includedOnWebsite: createIncludedCourseWebsiteCheck({ query: db.query }),
    } as unknown as MobileLearnDependencies
    return createMobileLearn(deps)
  }
  const user = (id: string): AwsVerifiedUser => ({ id, cognitoSub: 'placeholder-sub', email: 'placeholder@example.org' })

  it('opens a given lesson in the app while the plan is on, and refuses it once the plan ends (rule 4: a course that turned paid)', async () => {
    const { customer, course, person, manager } = await setup({ priceMinor: 0 })
    await give(manager, customer.companyId, course.courseId, [person])
    // Rule 4: the course turns paid after it was given; the app's catalogue may still list it as free.
    await db.query(`update public.learning_courses set access_type = 'paid', price_minor = 49900 where id = $1`, [course.courseId])

    const open = await app(course.slug).lesson(user(person), course.slug, course.lessons.intro!)
    expect(open.status).toBe(200)

    await privateTraining(customer.companyId, { enabled: false })
    const closed = await app(course.slug).lesson(user(person), course.slug, course.lessons.intro!)
    expect(closed.status).toBe(403)
  }, 120_000)

  it('change B: a paid course given from the plan answers "Open this course on the website" while the seat is open', async () => {
    const { customer, course, person, manager } = await setup()
    await give(manager, customer.companyId, course.courseId, [person])
    const paid = { accessType: 'paid' as const, priceMinor: 49_900 }

    const open = await app(course.slug, paid).lesson(user(person), course.slug, course.lessons.intro!)
    expect(open.status).toBe(404)
    expect(await open.json()).toEqual({
      error: { code: 'not_found', message: 'Open this course on the website' },
      openOnWebsite: true,
      message: 'Open this course on the website',
      url: `https://placeholder.example/learn/courses/${course.slug}`,
    })

    // Someone else, and the same person once the plan ends: the app's usual answer.
    const other = await staff(customer.companyId)
    expect(await (await app(course.slug, paid).course(user(other), course.slug)).json()).toEqual({ error: { code: 'not_found', message: 'This course isn’t available in the app.' } })
    await privateTraining(customer.companyId, { enabled: false })
    expect(await (await app(course.slug, paid).course(user(person), course.slug)).json()).toEqual({ error: { code: 'not_found', message: 'This course isn’t available in the app.' } })
  }, 120_000)
})
