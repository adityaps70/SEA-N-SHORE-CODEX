import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createLearnerCourseRepository } from '../learner-course-repository'
import { createActiveMentor, createProfile, createPublishedCourse } from '../learning-test-fixtures'
import { createCrewRepository } from './crew-repository'
import { createPrivateTrainingRepository } from './private-training-repository'
import { PRIVATE_TRAINING_CONSENT_VERSION } from './private-training-rules'
import { createStaffCoursesRepository, StaffCourseError } from './staff-courses-repository'

/**
 * Company private training (owner, 29 Dec 2026), the member's side: My Learning lists the organization's staff
 * courses; staff who accepted v1 accept v2 once before opening one; staff who stopped sharing keep access; removed
 * staff and outsiders have none; a closed training shows closed. Placeholder names only.
 */

let db: TestDatabase
let sequence = 0

beforeAll(async () => {
  db = await createTestDatabase()
}, 180_000)

afterAll(async () => {
  await db?.close()
})

const staffCourses = () => createStaffCoursesRepository({ query: db.query, transaction: db.transaction })

async function setup() {
  sequence += 1
  const owner = await createProfile(db.query, 'Placeholder Org Owner')
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ($1, 'Placeholder Marine Org', $2, true) returning id`,
    [`placeholder-staff-org-${sequence}`, owner],
  )
  const companyId = String(company!.id)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'owner', now())`, [companyId, owner])
  await db.query(`insert into public.company_private_training (company_id, enabled, staff_limit, video_hours_limit, ends_at) values ($1, true, 100, 25, now() + interval '1 year')`, [companyId])
  const trainer = await createActiveMentor(db.query)
  const course = await createPublishedCourse(db.query, trainer)
  await db.query(
    `update public.learning_courses set company_id = $2, mentor_id = null, created_by_user_id = $3, access_type = 'free', price_minor = 0 where id = $1`,
    [course.courseId, companyId, owner],
  )
  await createPrivateTrainingRepository({ query: db.query, transaction: db.transaction }).setStaffOnly(owner, course.courseId, true)
  return { companyId, owner, course }
}

async function staff(companyId: string, status: 'active' | 'withdrawn' | 'removed', consentVersion: string = PRIVATE_TRAINING_CONSENT_VERSION) {
  const profileId = await createProfile(db.query, 'Placeholder Crew Member')
  await db.query(
    `insert into public.company_training_learners (company_id, profile_id, status, consent_version, consented_at, withdrawn_at, removed_at)
     values ($1, $2, $3, $4, now(), case when $3 = 'withdrawn' then now() end, case when $3 = 'removed' then now() end)`,
    [companyId, profileId, status, consentVersion],
  )
  return profileId
}

describe('staff courses in My Learning', () => {
  it('lists the course for staff (sharing or not), starts it once, and opens it in the player', async () => {
    const { companyId, course } = await setup()
    const active = await staff(companyId, 'active')
    const notSharing = await staff(companyId, 'withdrawn')

    const [entry] = await staffCourses().staffTrainingForMember(active)
    expect(entry).toMatchObject({ companyId, sharing: 'active', open: true, needsNewConsent: false })
    expect(entry!.courses).toEqual([{ courseId: course.courseId, slug: course.slug, title: expect.any(String), state: 'not_started', batchMode: 'self_paced', batch: null }])

    expect(await staffCourses().startStaffCourse(active, course.courseId)).toEqual({ slug: course.slug, alreadyEnrolled: false })
    expect(await staffCourses().startStaffCourse(active, course.courseId)).toEqual({ slug: course.slug, alreadyEnrolled: true })
    expect((await staffCourses().staffTrainingForMember(active))[0]!.courses[0]!.state).toBe('in_progress')
    const learner = createLearnerCourseRepository({ query: db.query })
    expect(await learner.getLearnerCourse(active, course.slug)).toMatchObject({ staffOnly: true })

    expect((await staffCourses().staffTrainingForMember(notSharing))[0]).toMatchObject({ sharing: 'withdrawn', needsNewConsent: false })
    await staffCourses().startStaffCourse(notSharing, course.courseId)
    expect(await learner.getLearnerCourse(notSharing, course.slug)).not.toBeNull()
  }, 120_000)

  it('asks v1 staff to accept v2 once before they open a course, and records it', async () => {
    const { companyId, course } = await setup()
    const v1 = await staff(companyId, 'active', 'company-training-v1')

    expect((await staffCourses().staffTrainingForMember(v1))[0]).toMatchObject({ needsNewConsent: true, canAcceptNewConsent: true })
    await expect(staffCourses().startStaffCourse(v1, course.courseId)).rejects.toMatchObject({ code: 'staff_consent_needed' })

    expect(await staffCourses().acceptNewConsent(v1, companyId)).toEqual({ changed: true })
    expect(await staffCourses().acceptNewConsent(v1, companyId)).toEqual({ changed: false })
    const [row] = await db.query(`select consent_version from public.company_training_learners where profile_id = $1`, [v1])
    expect(row?.consent_version).toBe(PRIVATE_TRAINING_CONSENT_VERSION)
    const events = await db.query(`select event, consent_version, source from public.company_training_consent_events where profile_id = $1`, [v1])
    expect(events).toEqual([{ event: 'granted', consent_version: PRIVATE_TRAINING_CONSENT_VERSION, source: 'my_learning' }])
    const [audit] = await db.query(`select metadata from public.audit_events where actor_id = $1 and action = 'company_training.consent_updated'`, [v1])
    expect(audit?.metadata).toEqual({ consentVersion: PRIVATE_TRAINING_CONSENT_VERSION })
    expect(await staffCourses().startStaffCourse(v1, course.courseId)).toMatchObject({ alreadyEnrolled: false })
  }, 120_000)

  it('does not let v1 staff who stopped sharing accept v2 on their own (sharing again needs a new invitation)', async () => {
    const { companyId, course } = await setup()
    const stopped = await staff(companyId, 'withdrawn', 'company-training-v1')
    expect((await staffCourses().staffTrainingForMember(stopped))[0]).toMatchObject({ needsNewConsent: true, canAcceptNewConsent: false })
    await expect(staffCourses().acceptNewConsent(stopped, companyId)).rejects.toBeInstanceOf(StaffCourseError)
    await expect(staffCourses().startStaffCourse(stopped, course.courseId)).rejects.toMatchObject({ code: 'staff_consent_needed' })
  }, 120_000)

  it('gives removed staff and outsiders nothing, and shows a closed training as closed', async () => {
    const { companyId, course } = await setup()
    const removed = await staff(companyId, 'removed')
    const outsider = await createProfile(db.query, 'Placeholder Member')
    const active = await staff(companyId, 'active')

    expect(await staffCourses().staffTrainingForMember(removed)).toEqual([])
    expect(await staffCourses().staffTrainingForMember(outsider)).toEqual([])
    await expect(staffCourses().startStaffCourse(removed, course.courseId)).rejects.toMatchObject({ code: 'staff_course_not_found' })
    await expect(staffCourses().startStaffCourse(outsider, course.courseId)).rejects.toMatchObject({ code: 'staff_course_not_found' })
    await expect(staffCourses().acceptNewConsent(outsider, companyId)).rejects.toMatchObject({ code: 'staff_member_not_found' })

    await db.query(`update public.company_private_training set ends_at = now() - interval '1 minute' where company_id = $1`, [companyId])
    expect((await staffCourses().staffTrainingForMember(active))[0]).toMatchObject({ open: false, courses: [] })
    await expect(staffCourses().startStaffCourse(active, course.courseId)).rejects.toMatchObject({ code: 'staff_training_closed' })
    // v2 is never recorded while the organization's private training is closed (owner review, 2 Jan 2027).
    const v1 = await staff(companyId, 'active', 'company-training-v1')
    await expect(staffCourses().acceptNewConsent(v1, companyId)).rejects.toMatchObject({ code: 'staff_training_closed' })
    const [kept] = await db.query(`select consent_version from public.company_training_learners where profile_id = $1`, [v1])
    expect(kept?.consent_version).toBe('company-training-v1')
    expect(await db.query(`select 1 from public.company_training_consent_events where profile_id = $1`, [v1])).toEqual([])
    const [count] = await db.query(`select count(*)::int as count from public.learning_enrollments where course_id = $1`, [course.courseId])
    expect(Number(count!.count)).toBe(0)
  }, 120_000)

  it('a new invitation accepted today records v2, and stopping sharing keeps it (so access continues)', async () => {
    const { companyId, owner, course } = await setup()
    const crew = createCrewRepository({ query: db.query, transaction: db.transaction })
    const member = await staff(companyId, 'active')
    await crew.withdraw(member, companyId)
    const [row] = await db.query(`select status, consent_version from public.company_training_learners where profile_id = $1`, [member])
    expect(row).toEqual({ status: 'withdrawn', consent_version: PRIVATE_TRAINING_CONSENT_VERSION })
    expect(await staffCourses().startStaffCourse(member, course.courseId)).toMatchObject({ slug: course.slug })
    // Turning the setting off and on again does not count the organization's own staff as outside learners.
    const privateTraining = createPrivateTrainingRepository({ query: db.query, transaction: db.transaction })
    await privateTraining.setStaffOnly(owner, course.courseId, false)
    expect(await privateTraining.setStaffOnly(owner, course.courseId, true)).toEqual({ changed: true })
  }, 120_000)
})
