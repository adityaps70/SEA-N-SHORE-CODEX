import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createEnrollmentRepository } from '../enrollment-repository'
import { createLearnerCourseRepository } from '../learner-course-repository'
import { createMarketplaceRepository } from '../marketplace-repository'
import { createPublicCourseRepository } from '../public-course-repository'
import { createCertificateRepository } from '../certificate-repository'
import { createActiveMentor, createProfile, createPublishedCourse } from '../learning-test-fixtures'
import { createPrivateTrainingRepository, StaffOnlyError } from './private-training-repository'
import { PRIVATE_TRAINING_CONSENT_VERSION } from './private-training-rules'

/**
 * Company private training, part 1 (owner, 29 Dec 2026): a staff-only course is hidden from everyone but the
 * organization's staff and course team, on every surface, and access follows the staff list without touching
 * enrolments or certificates. Placeholder names only.
 */

let db: TestDatabase
let sequence = 0

beforeAll(async () => {
  db = await createTestDatabase()
}, 180_000)

afterAll(async () => {
  await db?.close()
})

async function organization() {
  sequence += 1
  const owner = await createProfile(db.query, 'Placeholder Org Owner')
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ($1, 'Placeholder Marine Org', $2, true) returning id`,
    [`placeholder-private-org-${sequence}`, owner],
  )
  const companyId = String(company!.id)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'owner', now())`, [companyId, owner])
  return { companyId, owner }
}

async function privateTraining(companyId: string, options: { enabled?: boolean; endsAt?: string | null } = {}) {
  await db.query(
    `insert into public.company_private_training (company_id, enabled, ends_at, staff_limit, video_hours_limit) values ($1, $2, $3, 100, 25)
     on conflict (company_id) do update set enabled = excluded.enabled, ends_at = excluded.ends_at`,
    [companyId, options.enabled ?? true, options.endsAt ?? new Date(Date.now() + 365 * 86_400_000).toISOString()],
  )
}

/** A published, free organization course with lessons (the learning fixture course, moved to the organization). */
async function staffOnlyCourse(companyId: string, owner: string) {
  const trainer = await createActiveMentor(db.query)
  const course = await createPublishedCourse(db.query, trainer)
  await db.query(
    `update public.learning_courses
     set company_id = $2, mentor_id = null, created_by_user_id = $3, access_type = 'free', price_minor = 0,
         is_discoverable = true, thumbnail_path = $4
     where id = $1`,
    [course.courseId, companyId, owner, `learning/${owner}/${course.courseId}/course_thumbnail/11111111-1111-4111-8111-111111111111.png`],
  )
  await db.query(`update public.learning_lessons set is_preview = true where id = $1`, [course.lessons.intro])
  return course
}

async function staff(companyId: string, status: 'active' | 'withdrawn' | 'removed', consentVersion = PRIVATE_TRAINING_CONSENT_VERSION) {
  const profileId = await createProfile(db.query, 'Placeholder Crew Member')
  await db.query(
    `insert into public.company_training_learners (company_id, profile_id, status, consent_version, consented_at, withdrawn_at, removed_at)
     values ($1, $2, $3, $4, now(), case when $3 = 'withdrawn' then now() end, case when $3 = 'removed' then now() end)`,
    [companyId, profileId, status, consentVersion],
  )
  return profileId
}

async function enrol(courseId: string, learnerId: string, source = 'free') {
  const [row] = await db.query(
    `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at)
     values ($1, $2, $3, 'active', now()) returning id`,
    [courseId, learnerId, source],
  )
  return String(row!.id)
}

async function setup() {
  const org = await organization()
  await privateTraining(org.companyId)
  const course = await staffOnlyCourse(org.companyId, org.owner)
  const privateRepository = createPrivateTrainingRepository({ query: db.query, transaction: db.transaction })
  await privateRepository.setStaffOnly(org.owner, course.courseId, true)
  return { ...org, course, privateRepository }
}

const marketplace = () => createMarketplaceRepository({ query: db.query })
const publicCourses = () => createPublicCourseRepository({ query: db.query })
const learner = () => createLearnerCourseRepository({ query: db.query })

describe('staff-only courses are hidden from everyone else', () => {
  it('is not in the catalogue, the organization page, the sitemap or site search, and its link is not found', async () => {
    const { companyId, course } = await setup()

    expect((await marketplace().listPublishedCourses()).map((item) => item.id)).not.toContain(course.courseId)
    expect((await marketplace().listPublishedCoursesForCompany(companyId)).map((item) => item.id)).not.toContain(course.courseId)
    expect(await marketplace().getPublishedCourseBySlug(course.slug)).toBeNull()
    expect((await publicCourses().listPublicCourseUrls(500)).map((item) => item.slug)).not.toContain(course.slug)
    const [indexed] = await db.query(`select visibility from public.search_documents where kind = 'course' and entity_id = $1`, [course.courseId])
    expect(indexed?.visibility).toBe('hidden')
  }, 120_000)

  it('shows no curriculum, no free preview and no cover to a signed-out visitor', async () => {
    const { course } = await setup()

    expect(await publicCourses().getPublicCurriculum(course.courseId)).toEqual([])
    expect(await publicCourses().getPreviewLesson(course.slug, course.lessons.intro!)).toBeNull()
    const [row] = await db.query(`select thumbnail_path from public.learning_courses where id = $1`, [course.courseId])
    expect(await publicCourses().isPublicCourseThumbnail(String(row!.thumbnail_path))).toBe(false)
  }, 120_000)

  it('refuses free enrolment to an ordinary member and to another organization’s admin', async () => {
    const { course } = await setup()
    const member = await createProfile(db.query, 'Placeholder Member')
    const other = await organization()
    const enrollments = createEnrollmentRepository({ query: db.query, transaction: db.transaction })

    await expect(enrollments.enrollFreeCourse(member, course.courseId)).rejects.toThrow()
    await expect(enrollments.enrollFreeCourse(other.owner, course.courseId)).rejects.toThrow()
    const [count] = await db.query(`select count(*)::int as count from public.learning_enrollments where course_id = $1`, [course.courseId])
    expect(Number(count!.count)).toBe(0)
  }, 120_000)

  it('gives a signed-in outsider no cover, and staff and the course team the cover', async () => {
    const { companyId, owner, course } = await setup()
    const member = await createProfile(db.query, 'Placeholder Member')
    const crew = await staff(companyId, 'active')
    const [row] = await db.query(`select thumbnail_path from public.learning_courses where id = $1`, [course.courseId])
    const path = String(row!.thumbnail_path)

    expect(await publicCourses().memberMayViewCourseThumbnail(path, member)).toBe(false)
    expect(await publicCourses().memberMayViewCourseThumbnail(path, crew)).toBe(true)
    expect(await publicCourses().memberMayViewCourseThumbnail(path, owner)).toBe(true)
  }, 120_000)
})

describe('only the staff list opens a staff-only course', () => {
  it('opens for active staff and staff who stopped sharing (v2), and the course team', async () => {
    const { companyId, owner, course } = await setup()
    const active = await staff(companyId, 'active')
    const withdrawn = await staff(companyId, 'withdrawn')
    for (const person of [active, withdrawn]) await enrol(course.courseId, person)
    await enrol(course.courseId, owner, 'admin')

    expect(await learner().getLearnerCourse(active, course.slug)).toMatchObject({ staffOnly: true })
    expect(await learner().getLearnerCourse(withdrawn, course.slug)).not.toBeNull()
    expect(await learner().getLearnerCourse(owner, course.slug)).not.toBeNull()
  }, 120_000)

  it('does not open for removed staff, staff who never accepted v2, another organization’s admin or an ordinary member, even when enrolled', async () => {
    const { companyId, course } = await setup()
    const removed = await staff(companyId, 'removed')
    const onlyV1 = await staff(companyId, 'active', 'company-training-v1')
    const other = await organization()
    const member = await createProfile(db.query, 'Placeholder Member')
    for (const person of [removed, onlyV1, other.owner, member]) await enrol(course.courseId, person)

    for (const person of [removed, onlyV1, other.owner, member]) {
      expect(await learner().getLearnerCourse(person, course.slug)).toBeNull()
    }
  }, 120_000)

  it('closes for staff when private training is switched off or its end date has passed, and opens again when it is back on', async () => {
    const { companyId, course } = await setup()
    const active = await staff(companyId, 'active')
    await enrol(course.courseId, active)

    await privateTraining(companyId, { enabled: false })
    expect(await learner().getLearnerCourse(active, course.slug)).toBeNull()
    await privateTraining(companyId, { enabled: true, endsAt: new Date(Date.now() - 60_000).toISOString() })
    expect(await learner().getLearnerCourse(active, course.slug)).toBeNull()
    await privateTraining(companyId, { enabled: true, endsAt: new Date(Date.now() + 86_400_000).toISOString() })
    expect(await learner().getLearnerCourse(active, course.slug)).not.toBeNull()
  }, 120_000)

  it('keeps a removed member’s enrolment and certificate; the certificate stays public but links to no course page', async () => {
    const { companyId, course } = await setup()
    const person = await staff(companyId, 'active')
    const enrollmentId = await enrol(course.courseId, person)
    const [certificate] = await db.query(
      `insert into public.learning_certificates (enrollment_id, course_id, learner_id, learner_name, course_title, mentor_name, completed_at)
       values ($1, $2, $3, 'Placeholder Crew Member', 'Fixture SIRE Readiness', 'Placeholder Marine Org', now()) returning verification_code`,
      [enrollmentId, course.courseId, person],
    )
    await db.query(`update public.company_training_learners set status = 'removed', removed_at = now() where profile_id = $1`, [person])

    expect(await learner().getLearnerCourse(person, course.slug)).toBeNull()
    const [kept] = await db.query(`select status from public.learning_enrollments where id = $1`, [enrollmentId])
    expect(kept?.status).toBe('active')
    const certificates = createCertificateRepository({ query: db.query, transaction: db.transaction })
    const publicCheck = await certificates.getCertificateByVerificationCode(String(certificate!.verification_code))
    expect(publicCheck).not.toBeNull()
    expect(JSON.stringify(publicCheck)).not.toContain(course.slug)
    expect((await certificates.listForProfile(person, { includeHidden: false })).length).toBe(1)
  }, 120_000)
})

describe('the "Staff only" setting', () => {
  it('is changed only by the organization’s training managers while private training is on, on a free course without outside learners', async () => {
    const org = await organization()
    const repository = createPrivateTrainingRepository({ query: db.query, transaction: db.transaction })
    const course = await staffOnlyCourse(org.companyId, org.owner)
    const member = await createProfile(db.query, 'Placeholder Member')

    await expect(repository.setStaffOnly(org.owner, course.courseId, true)).rejects.toMatchObject({ code: 'private_training_off' })
    await privateTraining(org.companyId)
    await expect(repository.setStaffOnly(member, course.courseId, true)).rejects.toMatchObject({ code: 'course_not_found' })
    await db.query(`update public.learning_courses set access_type = 'paid', price_minor = 50000 where id = $1`, [course.courseId])
    await expect(repository.setStaffOnly(org.owner, course.courseId, true)).rejects.toMatchObject({ code: 'staff_only_paid' })
    await db.query(`update public.learning_courses set access_type = 'free', price_minor = 0 where id = $1`, [course.courseId])
    const outsider = await createProfile(db.query, 'Placeholder Member')
    const enrollmentId = await enrol(course.courseId, outsider)
    await expect(repository.setStaffOnly(org.owner, course.courseId, true)).rejects.toBeInstanceOf(StaffOnlyError)
    await db.query(`delete from public.learning_enrollments where id = $1`, [enrollmentId])

    expect(await repository.setStaffOnly(org.owner, course.courseId, true)).toEqual({ changed: true })
    expect(await repository.staffOnlyPanel(org.owner, course.courseId)).toEqual({
      courseId: course.courseId,
      staffOnly: true,
      privateTrainingOn: true,
      audience: 'staff',
      publicReviewRequestedAt: null,
      everPublished: true,
      inReview: false,
    })
    expect(await repository.staffOnlyPanel(member, course.courseId)).toBeNull()
    const [audit] = await db.query(`select action, metadata from public.audit_events where target_id = $1 and action = 'course.staff_only_changed'`, [course.courseId])
    expect(audit?.metadata).toMatchObject({ staffOnly: true })
    // Part 3c (owner, 29 Dec): turning it off on a published course asks Sea N Shore's review; it stays staff only
    // until then (course-audience.integration.test.ts covers the review).
    expect(await repository.setStaffOnly(org.owner, course.courseId, false)).toEqual({ changed: false, publicReviewRequested: true })
    expect(await marketplace().getPublishedCourseBySlug(course.slug)).toBeNull()
  }, 120_000)

  it('refuses while someone outside the organization runs one of its classes, naming who must be removed (owner, 29 Dec)', async () => {
    const org = await organization()
    await privateTraining(org.companyId)
    const repository = createPrivateTrainingRepository({ query: db.query, transaction: db.transaction })
    const course = await staffOnlyCourse(org.companyId, org.owner)
    const [batch] = await db.query(
      `insert into public.learning_course_batches (course_id, title, starts_at, ends_at, time_zone, status)
       values ($1, 'Placeholder class', now(), now() + interval '30 days', 'Asia/Kolkata', 'running') returning id`,
      [course.courseId],
    )
    const outsideTrainer = await createProfile(db.query, 'Placeholder Outside Trainer')
    const teamTrainer = await createProfile(db.query, 'Placeholder Team Trainer')
    await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'member', now())`, [org.companyId, teamTrainer])
    await db.query(`insert into public.learning_batch_instructors (batch_id, profile_id) values ($1, $2), ($1, $3)`, [batch!.id, outsideTrainer, teamTrainer])

    await expect(repository.setStaffOnly(org.owner, course.courseId, true)).rejects.toMatchObject({ code: 'staff_only_outside_runners', names: ['Placeholder Outside Trainer'] })
    await expect(repository.setCourseAudience(org.owner, course.courseId, 'staff')).rejects.toMatchObject({ code: 'staff_only_outside_runners' })
    const [still] = await db.query(`select staff_only from public.learning_courses where id = $1`, [course.courseId])
    expect(still?.staff_only).toBe(false)

    await db.query(`delete from public.learning_batch_instructors where batch_id = $1 and profile_id = $2`, [batch!.id, outsideTrainer])
    expect(await repository.setStaffOnly(org.owner, course.courseId, true)).toEqual({ changed: true })
  }, 120_000)

  it('the database refuses a paid staff-only course and a personal one', async () => {
    const trainer = await createActiveMentor(db.query)
    const personal = await createPublishedCourse(db.query, trainer, { priceMinor: 0 })
    await expect(db.query(`update public.learning_courses set staff_only = true where id = $1`, [personal.courseId])).rejects.toThrow()
    const { course } = await setup()
    await expect(db.query(`update public.learning_courses set price_minor = 50000 where id = $1`, [course.courseId])).rejects.toThrow()
  }, 120_000)

  it('the database refuses private training switched on without its limits and end date, and an audience that contradicts the setting', async () => {
    const org = await organization()
    await expect(db.query(`insert into public.company_private_training (company_id, enabled) values ($1, true)`, [org.companyId])).rejects.toThrow()
    await expect(db.query(
      `insert into public.company_private_training (company_id, enabled, staff_limit, video_hours_limit) values ($1, true, 100, 25)`, [org.companyId],
    )).rejects.toThrow()
    // Off, nothing is required yet.
    await db.query(`insert into public.company_private_training (company_id, enabled) values ($1, false)`, [org.companyId])
    const { course } = await setup()
    const [row] = await db.query(`select audience from public.learning_courses where id = $1`, [course.courseId])
    expect(row?.audience).toBe('staff')
    await expect(db.query(`update public.learning_courses set audience = 'everyone' where id = $1`, [course.courseId])).rejects.toThrow()
    const trainer = await createActiveMentor(db.query)
    const personal = await createPublishedCourse(db.query, trainer, { priceMinor: 0 })
    await expect(db.query(`update public.learning_courses set public_review_requested_at = now() where id = $1`, [personal.courseId])).rejects.toThrow()
    // 0016's older rule of a similar name (at most 30 target-audience tags) is untouched by 0134.
    const tags = Array.from({ length: 31 }, (_, index) => `tag-${index}`)
    await expect(db.query(`update public.learning_courses set target_audience = $2 where id = $1`, [personal.courseId, tags])).rejects.toThrow()
  }, 120_000)
})
