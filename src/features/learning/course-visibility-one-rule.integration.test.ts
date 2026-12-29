import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { planVisibleSql } from '@/features/billing/plan-visibility'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { INCIDENT_INVESTIGATION_CATEGORY, notIncidentCourseSql } from './course-categories'
import { courseListedSql, courseOpenToNewLearnersSql, coursePublisherJoinsSql } from './course-publication'
import { createActiveMentor, createProfile, createPublishedCourse } from './learning-test-fixtures'

/**
 * One visibility rule (private training, PR 1): the catalogue, site search, the live course count and "More courses
 * by" used hand-written copies of the course visibility rule. They now call the shared helpers. This test keeps the
 * old copies, verbatim, as the reference, and checks that each returns exactly the same courses as its replacement
 * over courses in every state, so the change shows nobody anything new and hides nothing.
 */

const OLD_JOINS = `left join public.learning_mentors mentor on mentor.id = course.mentor_id
  left join public.learning_mentor_applications application
    on application.user_id = mentor.user_id and application.status = 'approved'
  left join public.companies company on company.id = course.company_id`

/** marketplace-repository marketplaceVisibility, before. */
const OLD_MARKETPLACE = `course.status = 'published'
  and (
    (
      course.company_id is null
      and mentor.status = 'active'
      and application.status = 'approved'
    )
    or (
      course.company_id is not null
      and company.is_verified = true
    )
  )
  and course.removed_at is null
  and ${planVisibleSql('course', 'course')}`

/** search-repository COURSE_OPEN, before (no joins: exists subqueries). */
const OLD_SEARCH = `course.status = 'published' and course.removed_at is null and course.is_discoverable = true and ${planVisibleSql('course', 'course')}
  and ((course.company_id is null and exists (
          select 1 from public.learning_mentors mentor
          join public.learning_mentor_applications application on application.user_id = mentor.user_id and application.status = 'approved'
          where mentor.id = course.mentor_id and mentor.status = 'active'))
       or (course.company_id is not null and exists (select 1 from public.companies course_company where course_company.id = course.company_id and course_company.is_verified = true)))`

let db: TestDatabase
let sequence = 0

beforeAll(async () => {
  db = await createTestDatabase()
  await seedEveryState()
}, 180_000)

afterAll(async () => {
  await db?.close()
})

async function companyCourse(verified: boolean) {
  sequence += 1
  const owner = await createProfile(db.query, 'Placeholder Org Owner')
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ($1, 'Placeholder Marine Org', $2, $3) returning id`,
    [`placeholder-one-rule-org-${sequence}`, owner, verified],
  )
  const [course] = await db.query(
    `insert into public.learning_courses (company_id, created_by_user_id, slug, title, description, category, level, access_type, price_minor, currency, certificate_enabled, status, published_at, approved_at, is_discoverable)
     values ($1, $2, $3, 'Placeholder Org Course', 'A placeholder organization course for the one-rule tests.', 'Vetting & Inspections', 'beginner', 'free', 0, 'INR', false, 'published', now(), now(), true) returning id`,
    [company!.id, owner, `placeholder-one-rule-course-${sequence}`],
  )
  return { courseId: String(course!.id), mentorId: null as string | null, companyId: String(company!.id) }
}

async function trainerCourse() {
  const trainer = await createActiveMentor(db.query)
  const course = await createPublishedCourse(db.query, trainer)
  await db.query(`update public.learning_courses set is_discoverable = true where id = $1`, [course.courseId])
  return { courseId: course.courseId, mentorId: trainer.mentorId, companyId: null as string | null }
}

/** One course in each state the rules look at: listed, hidden from lists, archived, draft, removed, incident, a
 * suspended trainer, a trainer whose application is not approved, verified and unverified organizations. */
async function seedEveryState() {
  await trainerCourse()
  const hidden = await trainerCourse()
  await db.query(`update public.learning_courses set is_discoverable = false where id = $1`, [hidden.courseId])
  const archived = await trainerCourse()
  await db.query(`update public.learning_courses set status = 'archived' where id = $1`, [archived.courseId])
  const draft = await trainerCourse()
  await db.query(`update public.learning_courses set status = 'draft' where id = $1`, [draft.courseId])
  const removed = await trainerCourse()
  await db.query(`update public.learning_courses set removed_at = now() where id = $1`, [removed.courseId])
  const incident = await trainerCourse()
  await db.query(`update public.learning_courses set category = $2 where id = $1`, [incident.courseId, INCIDENT_INVESTIGATION_CATEGORY])
  const suspended = await trainerCourse()
  await db.query(`update public.learning_mentors set status = 'suspended' where id = $1`, [suspended.mentorId])
  const unapproved = await trainerCourse()
  await db.query(
    `update public.learning_mentor_applications set status = 'rejected'
     where user_id = (select user_id from public.learning_mentors where id = $1)`,
    [unapproved.mentorId],
  )
  await companyCourse(true)
  const hiddenOrg = await companyCourse(true)
  await db.query(`update public.learning_courses set is_discoverable = false where id = $1`, [hiddenOrg.courseId])
  await companyCourse(false)
}

async function ids(where: string, joins = OLD_JOINS) {
  const rows = await db.query(`select course.id from public.learning_courses course ${joins} where ${where} group by course.id order by course.id`)
  return rows.map((row) => String(row.id))
}

describe('one course visibility rule (no behaviour change)', () => {
  it('seeds courses that each rule both shows and hides', async () => {
    const all = await ids('true')
    const open = await ids(courseOpenToNewLearnersSql(), coursePublisherJoinsSql())
    const listed = await ids(courseListedSql(), coursePublisherJoinsSql())
    expect(all.length).toBeGreaterThan(open.length)
    expect(open.length).toBeGreaterThan(listed.length)
    expect(listed.length).toBeGreaterThan(0)
  }, 120_000)

  it('catalogue and course page: the shared rule shows the same courses as the old copy', async () => {
    expect(await ids(courseOpenToNewLearnersSql(), coursePublisherJoinsSql())).toEqual(await ids(OLD_MARKETPLACE))
    expect(await ids(courseListedSql(), coursePublisherJoinsSql())).toEqual(await ids(`${OLD_MARKETPLACE} and course.is_discoverable = true`))
  }, 120_000)

  it('site search: the shared rule inside an exists shows the same courses as the old subquery copy', async () => {
    const before = await ids(OLD_SEARCH, '')
    const after = (
      await db.query(
        `select candidate.id from public.learning_courses candidate
         where exists (select 1 from public.learning_courses course ${coursePublisherJoinsSql()} where course.id = candidate.id and ${courseListedSql()})
         order by candidate.id`,
      )
    ).map((row) => String(row.id))
    expect(after).toEqual(before)
  }, 120_000)

  it('live course count: the same number as the old copy (open courses, not incidents, discoverable or not)', async () => {
    const [before] = await db.query(`select count(*)::int as count from public.learning_courses course ${OLD_JOINS} where ${OLD_MARKETPLACE} and ${notIncidentCourseSql('course')}`)
    const [after] = await db.query(
      `select count(*)::int as count from public.learning_courses course ${coursePublisherJoinsSql()} where ${courseOpenToNewLearnersSql()} and ${notIncidentCourseSql('course')}`,
    )
    expect(after!.count).toBe(before!.count)
    expect(Number(after!.count)).toBeGreaterThan(0)
  }, 120_000)
})
