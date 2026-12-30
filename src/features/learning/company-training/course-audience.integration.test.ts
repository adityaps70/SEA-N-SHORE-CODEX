import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createLearningAdminRepository } from '../admin-repository'
import { createCourseRepository, type CourseDraftInput } from '../course-repository'
import { createCourseRevisionRepository } from '../course-revision-repository'
import { createMarketplaceRepository } from '../marketplace-repository'
import { createActiveMentor, createAdministrator, createProfile, createPublishedCourse } from '../learning-test-fixtures'
import { CourseAudienceCheckError } from './course-audience-check'
import { createPrivateTrainingRepository, StaffOnlyError } from './private-training-repository'
import { createPublicReviewRepository, PublicReviewError } from './public-review-repository'

/**
 * Private training 3c (owner, 29 Dec 2026): "Who is this course for?" is asked when an organization with private
 * training creates a course (no default), is required before review, and shows on Sea N Shore's review page and the
 * Studio list. A published staff-only course goes public only after Sea N Shore approves it. Placeholder names only.
 */

let db: TestDatabase
let sequence = 0

beforeAll(async () => {
  db = await createTestDatabase()
}, 180_000)

afterAll(async () => {
  await db?.close()
})

function repositories() {
  const deps = { query: db.query, transaction: db.transaction }
  return {
    courses: createCourseRepository(deps),
    revisions: createCourseRevisionRepository(deps),
    admin: createLearningAdminRepository(deps),
    privateTraining: createPrivateTrainingRepository(deps),
    publicReview: createPublicReviewRepository(deps),
    marketplace: createMarketplaceRepository({ query: db.query }),
  }
}

async function organization(options: { privateTraining?: boolean } = {}) {
  sequence += 1
  const owner = await createProfile(db.query, 'Placeholder Org Owner')
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ($1, 'Placeholder Marine Org', $2, true) returning id`,
    [`placeholder-audience-org-${sequence}`, owner],
  )
  const companyId = String(company!.id)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'owner', now())`, [companyId, owner])
  if (options.privateTraining !== false) {
    await db.query(
      `insert into public.company_private_training (company_id, enabled, ends_at, staff_limit, video_hours_limit)
       values ($1, true, now() + interval '365 days', 100, 25)`,
      [companyId],
    )
  }
  return { companyId, owner }
}

function draft(overrides: Partial<CourseDraftInput> = {}): CourseDraftInput {
  sequence += 1
  return {
    slug: `placeholder-audience-course-${sequence}`,
    title: 'Placeholder Bridge Watch Course',
    subtitle: null,
    description: 'A placeholder organization course used by automated tests of the course audience question only.',
    category: 'Deck',
    level: 'beginner',
    language: 'English',
    thumbnailPath: null,
    trailerPath: null,
    learningOutcomes: ['Keep a safe bridge watch'],
    requirements: [],
    targetAudience: [],
    accessType: 'free',
    priceMinor: 0,
    discountPriceMinor: null,
    currency: 'INR',
    certificateEnabled: false,
    courseFormat: 'recorded',
    ...overrides,
  }
}

async function courseRow(courseId: string) {
  const [row] = await db.query(
    `select staff_only, audience, public_review_requested_at, public_review_requested_by from public.learning_courses where id = $1`,
    [courseId],
  )
  return row!
}

async function audits(courseId: string) {
  const rows = await db.query(`select action, actor_id, metadata from public.audit_events where target_id = $1 order by created_at, id`, [courseId])
  return rows.map((row) => String(row.action))
}

/**
 * A complete organization course (the learning fixture, moved to the organization), with the given status. "published"
 * is a live course; "draft" has never been published.
 */
async function organizationCourse(companyId: string, owner: string, status: 'draft' | 'published' = 'published') {
  const trainer = await createActiveMentor(db.query)
  const course = await createPublishedCourse(db.query, trainer)
  await db.query(
    `update public.learning_courses
     set company_id = $2, mentor_id = null, created_by_user_id = $3, access_type = 'free', price_minor = 0, is_discoverable = true,
         status = $4,
         published_at = case when $4 = 'published' then coalesce(published_at, now()) else null end,
         approved_at = case when $4 = 'published' then coalesce(approved_at, now()) else null end
     where id = $1`,
    [course.courseId, companyId, owner, status],
  )
  return course
}

async function publishedStaffOnlyCourse() {
  const org = await organization()
  const course = await organizationCourse(org.companyId, org.owner)
  await repositories().privateTraining.setCourseAudience(org.owner, course.courseId, 'staff')
  return { ...org, course }
}

describe('creating a course: "Who is this course for?"', () => {
  it('is required for an organization with private training on, with no default', async () => {
    const { companyId, owner } = await organization()
    const { courses } = repositories()

    await expect(courses.createCourse(owner, { ...draft(), publisherType: 'organization', companyId })).rejects.toBeInstanceOf(CourseAudienceCheckError)
    await expect(courses.createCourse(owner, { ...draft(), publisherType: 'organization', companyId, audience: null }))
      .rejects.toMatchObject({ code: 'course_audience_required' })
    const [count] = await db.query(`select count(*)::int as count from public.learning_courses where company_id = $1`, [companyId])
    expect(Number(count!.count)).toBe(0)

    const staff = await courses.createCourse(owner, { ...draft(), publisherType: 'organization', companyId, audience: 'staff' })
    expect(await courseRow(staff.courseId)).toMatchObject({ staff_only: true, audience: 'staff' })
    const everyone = await courses.createCourse(owner, { ...draft(), publisherType: 'organization', companyId, audience: 'everyone' })
    expect(await courseRow(everyone.courseId)).toMatchObject({ staff_only: false, audience: 'everyone' })
  }, 120_000)

  it('makes a staff-only course free: a paid "Only our staff" course is refused', async () => {
    const { companyId, owner } = await organization()
    await expect(repositories().courses.createCourse(owner, {
      ...draft({ accessType: 'paid', priceMinor: 99900 }), publisherType: 'organization', companyId, audience: 'staff',
    })).rejects.toMatchObject({ code: 'course_staff_only_paid' })
  }, 120_000)

  it('is not asked without private training, nor for personal courses: nothing is stored', async () => {
    const { companyId, owner } = await organization({ privateTraining: false })
    const { courses } = repositories()
    const created = await courses.createCourse(owner, { ...draft(), publisherType: 'organization', companyId })
    expect(await courseRow(created.courseId)).toMatchObject({ staff_only: false, audience: null })
    // An answer sent anyway is ignored.
    const ignored = await courses.createCourse(owner, { ...draft(), publisherType: 'organization', companyId, audience: 'staff' })
    expect(await courseRow(ignored.courseId)).toMatchObject({ staff_only: false, audience: null })

    const trainer = await createActiveMentor(db.query)
    const personal = await courses.createCourse(trainer.userId, draft())
    expect(await courseRow(personal.courseId)).toMatchObject({ staff_only: false, audience: null })
  }, 120_000)
})

describe('sending a course for review', () => {
  it('is refused until the question is answered, then shows the answer on the review page and the Studio list', async () => {
    const { companyId, owner } = await organization()
    const { courses, admin, privateTraining } = repositories()
    const course = await organizationCourse(companyId, owner, 'draft')

    await expect(courses.submitCourse(owner, course.courseId)).rejects.toMatchObject({ code: 'course_audience_required' })
    const [status] = await db.query(`select status from public.learning_courses where id = $1`, [course.courseId])
    expect(status?.status).toBe('draft')
    expect((await courses.listOwnedCourses(owner)).find((item) => item.id === course.courseId)?.audience).toBeNull()

    // Answered on the edit page (the "Staff only" panel).
    expect(await privateTraining.staffOnlyPanel(owner, course.courseId)).toMatchObject({ audience: null, privateTrainingOn: true, everPublished: false })
    await privateTraining.setCourseAudience(owner, course.courseId, 'staff')
    await expect(courses.submitCourse(owner, course.courseId)).resolves.toBe(true)

    const reviewer = await createAdministrator(db.query)
    const item = (await admin.listCoursesForReview(reviewer, 'submitted')).find((entry) => entry.courseId === course.courseId)
    expect(item?.audience).toBe('staff')
    expect((await courses.listOwnedCourses(owner)).find((entry) => entry.id === course.courseId)).toMatchObject({ audience: 'staff', publicReviewRequested: false })
  }, 120_000)

  it('is not held back without private training, and a personal course shows "Not asked"', async () => {
    const { companyId, owner } = await organization({ privateTraining: false })
    const { courses, admin } = repositories()
    const course = await organizationCourse(companyId, owner, 'draft')
    await expect(courses.submitCourse(owner, course.courseId)).resolves.toBe(true)

    const trainer = await createActiveMentor(db.query)
    const personal = await createPublishedCourse(db.query, trainer)
    await db.query(`update public.learning_courses set status = 'draft', published_at = null, approved_at = null where id = $1`, [personal.courseId])
    await courses.submitCourse(trainer.userId, personal.courseId)

    const reviewer = await createAdministrator(db.query)
    const queue = await admin.listCoursesForReview(reviewer, 'submitted')
    expect(queue.find((entry) => entry.courseId === course.courseId)?.audience ?? null).toBeNull()
    expect(queue.find((entry) => entry.courseId === personal.courseId)?.audience).toBeUndefined()
  }, 120_000)

  it('checks changes to a published course against the live course’s answer, and keeps a staff-only course free', async () => {
    const { companyId, owner } = await organization()
    const { courses, revisions, privateTraining } = repositories()
    const course = await organizationCourse(companyId, owner)
    const { revisionCourseId } = await revisions.startRevision(owner, course.courseId)

    await expect(courses.submitCourse(owner, revisionCourseId)).rejects.toMatchObject({ code: 'course_audience_required' })
    await privateTraining.setCourseAudience(owner, course.courseId, 'staff')
    await db.query(`update public.learning_courses set access_type = 'paid', price_minor = 99900 where id = $1`, [revisionCourseId])
    await expect(courses.submitCourse(owner, revisionCourseId)).rejects.toMatchObject({ code: 'course_staff_only_paid' })
    await db.query(`update public.learning_courses set access_type = 'free', price_minor = 0 where id = $1`, [revisionCourseId])
    await expect(courses.submitCourse(owner, revisionCourseId)).resolves.toBe(true)
  }, 120_000)
})

describe('making a published staff-only course public', () => {
  it('asks Sea N Shore’s review; the course stays staff only and hidden until a platform administrator approves', async () => {
    const { owner, course } = await publishedStaffOnlyCourse()
    const { privateTraining, publicReview, marketplace } = repositories()

    expect(await privateTraining.setCourseAudience(owner, course.courseId, 'everyone')).toEqual({ changed: false, publicReviewRequested: true })
    expect(await courseRow(course.courseId)).toMatchObject({ staff_only: true, audience: 'staff', public_review_requested_by: owner })
    expect(await marketplace.getPublishedCourseBySlug(course.slug)).toBeNull()
    expect((await marketplace.listPublishedCourses()).map((item) => item.id)).not.toContain(course.courseId)
    expect(await privateTraining.staffOnlyPanel(owner, course.courseId)).toMatchObject({ staffOnly: true, publicReviewRequestedAt: expect.any(String) })
    // Asking again changes nothing.
    expect(await privateTraining.setStaffOnly(owner, course.courseId, false)).toEqual({ changed: false, publicReviewRequested: true })

    const reviewer = await createAdministrator(db.query)
    expect((await publicReview.listRequests(reviewer)).map((request) => request.courseId)).toContain(course.courseId)

    // Not an administrator (here, the organization's own owner): refused, nothing changes.
    await expect(publicReview.decide(owner, course.courseId, 'approve')).rejects.toBeInstanceOf(PublicReviewError)
    expect(await courseRow(course.courseId)).toMatchObject({ staff_only: true })

    await publicReview.decide(reviewer, course.courseId, 'approve')
    expect(await courseRow(course.courseId)).toMatchObject({ staff_only: false, audience: 'everyone', public_review_requested_at: null, public_review_requested_by: null })
    expect(await marketplace.getPublishedCourseBySlug(course.slug)).not.toBeNull()
    expect((await publicReview.listRequests(reviewer)).map((request) => request.courseId)).not.toContain(course.courseId)
    expect(await audits(course.courseId)).toEqual(expect.arrayContaining(['course.public_review_requested', 'course.public_review_approved']))
    const [notice] = await db.query(
      `select notification_type::text as type, details from public.notifications where recipient_id = $1 and course_id = $2`,
      [owner, course.courseId],
    )
    expect(notice).toMatchObject({ type: 'learning_course_approved', details: expect.objectContaining({ publicReview: true }) })
  }, 120_000)

  it('declining clears the request with the reason, keeps it staff only and tells the requester', async () => {
    const { owner, course } = await publishedStaffOnlyCourse()
    const { privateTraining, publicReview, marketplace } = repositories()
    await privateTraining.setCourseAudience(owner, course.courseId, 'everyone')
    const reviewer = await createAdministrator(db.query)

    await publicReview.decide(reviewer, course.courseId, 'decline', 'Placeholder reason: the course names internal procedures.')
    expect(await courseRow(course.courseId)).toMatchObject({ staff_only: true, audience: 'staff', public_review_requested_at: null })
    expect(await marketplace.getPublishedCourseBySlug(course.slug)).toBeNull()
    await expect(publicReview.decide(reviewer, course.courseId, 'approve')).rejects.toMatchObject({ code: 'public_review_not_requested' })
    const [audit] = await db.query(`select metadata from public.audit_events where target_id = $1 and action = 'course.public_review_declined'`, [course.courseId])
    expect(audit?.metadata).toMatchObject({ reason: 'Placeholder reason: the course names internal procedures.' })
    const [notice] = await db.query(
      `select notification_type::text as type, details from public.notifications where recipient_id = $1 and course_id = $2`,
      [owner, course.courseId],
    )
    expect(notice).toMatchObject({ type: 'learning_course_changes_requested', details: expect.objectContaining({ publicReview: true }) })
  }, 120_000)

  it('the organization can cancel its request; choosing "Only our staff" again cancels it too', async () => {
    const { owner, course } = await publishedStaffOnlyCourse()
    const { privateTraining } = repositories()
    const member = await createProfile(db.query, 'Placeholder Member')

    await privateTraining.setCourseAudience(owner, course.courseId, 'everyone')
    await expect(privateTraining.cancelPublicReview(member, course.courseId)).rejects.toBeInstanceOf(StaffOnlyError)
    expect(await privateTraining.cancelPublicReview(owner, course.courseId)).toEqual({ changed: true })
    expect(await courseRow(course.courseId)).toMatchObject({ staff_only: true, public_review_requested_at: null })

    await privateTraining.setCourseAudience(owner, course.courseId, 'everyone')
    expect(await privateTraining.setCourseAudience(owner, course.courseId, 'staff')).toEqual({ changed: true })
    expect(await courseRow(course.courseId)).toMatchObject({ staff_only: true, public_review_requested_at: null })
    expect((await audits(course.courseId)).filter((action) => action === 'course.public_review_cancelled')).toHaveLength(2)
  }, 120_000)

  it('an unpublished draft switches freely; a staff-only course in its first review must be withdrawn first', async () => {
    const { companyId, owner } = await organization()
    const { courses, privateTraining } = repositories()
    const course = await organizationCourse(companyId, owner, 'draft')
    await privateTraining.setCourseAudience(owner, course.courseId, 'staff')

    expect(await privateTraining.setCourseAudience(owner, course.courseId, 'everyone')).toEqual({ changed: true })
    expect(await courseRow(course.courseId)).toMatchObject({ staff_only: false, audience: 'everyone', public_review_requested_at: null })
    expect(await privateTraining.setCourseAudience(owner, course.courseId, 'staff')).toEqual({ changed: true })

    await courses.submitCourse(owner, course.courseId)
    await expect(privateTraining.setCourseAudience(owner, course.courseId, 'everyone')).rejects.toMatchObject({ code: 'audience_in_review' })
    await courses.withdrawCourse(owner, course.courseId)
    expect(await privateTraining.setCourseAudience(owner, course.courseId, 'everyone')).toEqual({ changed: true })
    const actions = await audits(course.courseId)
    expect(actions.filter((action) => action === 'course.staff_only_changed').length).toBeGreaterThanOrEqual(4)
    expect(actions).not.toContain('course.public_review_requested')
  }, 120_000)
})
