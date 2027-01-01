import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createActiveMentor, createProfile, createPublishedCourse } from '../learning-test-fixtures'

/**
 * Migration 0135 (owner, 30 Dec 2026): free seats for our own public courses, for organizations on a private training
 * plan. Schema only: the switch defaults off, a free seat has no order or price, one assigned seat per person and
 * course, an ended seat records when and why, and an enrollment can point at the free seat that created it.
 * Placeholder names only.
 */

let db: TestDatabase

beforeAll(async () => {
  db = await createTestDatabase()
}, 180_000)

afterAll(async () => {
  await db?.close()
})

async function fixture() {
  const owner = await createProfile(db.query, 'Placeholder Org Owner')
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ('placeholder-included-org', 'Placeholder Marine Org', $1, true) returning id`,
    [owner],
  )
  const companyId = String(company!.id)
  await db.query(
    `insert into public.company_private_training (company_id, enabled, ends_at, staff_limit, video_hours_limit)
     values ($1, true, now() + interval '1 year', 100, 25)`,
    [companyId],
  )
  const trainer = await createActiveMentor(db.query)
  const course = await createPublishedCourse(db.query, trainer)
  const learner = await createProfile(db.query, 'Placeholder Crew Member')
  const [enrollment] = await db.query(
    `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at)
     values ($1, $2, 'free', 'active', now()) returning id`,
    [course.courseId, learner],
  )
  return { owner, companyId, courseId: course.courseId, learner, enrollmentId: String(enrollment!.id) }
}

describe('migration 0135: included free seats', () => {
  it('adds the per-organization switch, off by default', async () => {
    const { companyId } = await fixture()
    const [row] = await db.query(`select includes_platform_courses from public.company_private_training where company_id = $1`, [companyId])
    expect(row!.includes_platform_courses).toBe(false)

    const columns = await db.query(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'company_training_included_seats'`,
    )
    // A free seat never carries an order, a price or an earning.
    expect(columns.map((column) => column.column_name)).not.toContain('order_id')
    for (const name of columns.map((column) => String(column.column_name))) expect(name).not.toMatch(/\b(order\w*|price\w*|amount\w*|earnings?|invoice\w*)\b/)
  })

  it('keeps one assigned seat per person and course, and records how a seat ended', async () => {
    const [company] = await db.query(`select company_id from public.company_private_training limit 1`)
    const companyId = String(company!.company_id)
    const [enrollment] = await db.query(`select id, course_id, learner_id from public.learning_enrollments limit 1`)
    const courseId = String(enrollment!.course_id)
    const learner = String(enrollment!.learner_id)

    const [seat] = await db.query(
      `insert into public.company_training_included_seats (company_id, course_id, learner_id, enrollment_id) values ($1, $2, $3, $4)
       returning id, status, assigned_at, ended_at, end_reason`,
      [companyId, courseId, learner, enrollment!.id],
    )
    expect(seat).toMatchObject({ status: 'assigned', ended_at: null, end_reason: null })
    expect(seat!.assigned_at).toBeTruthy()

    await db.query(`update public.learning_enrollments set company_included_seat_id = $1 where id = $2`, [seat!.id, enrollment!.id])
    const [linked] = await db.query(`select company_included_seat_id from public.learning_enrollments where id = $1`, [enrollment!.id])
    expect(linked!.company_included_seat_id).toBe(seat!.id)

    // A second assigned seat for the same person and course is refused.
    await expect(
      db.query(`insert into public.company_training_included_seats (company_id, course_id, learner_id) values ($1, $2, $3)`, [companyId, courseId, learner]),
    ).rejects.toThrow()

    // Ending a seat needs both a time and a known reason.
    await expect(db.query(`update public.company_training_included_seats set status = 'ended' where id = $1`, [seat!.id])).rejects.toThrow()
    await expect(
      db.query(`update public.company_training_included_seats set status = 'ended', ended_at = now(), end_reason = 'expired_somehow' where id = $1`, [seat!.id]),
    ).rejects.toThrow()
    await db.query(`update public.company_training_included_seats set status = 'ended', ended_at = now(), end_reason = 'left_staff' where id = $1`, [seat!.id])

    // After it ended, the same person can be given the course again (a new assigned seat).
    await db.query(`insert into public.company_training_included_seats (company_id, course_id, learner_id) values ($1, $2, $3)`, [companyId, courseId, learner])

    // A seat for someone who already had the course (for example they bought it) carries no enrollment.
    const other = await createProfile(db.query, 'Placeholder Crew Member Two')
    const [unlinked] = await db.query(
      `insert into public.company_training_included_seats (company_id, course_id, learner_id) values ($1, $2, $3) returning enrollment_id`,
      [companyId, courseId, other],
    )
    expect(unlinked!.enrollment_id).toBeNull()

    // Unknown statuses are refused.
    await expect(
      db.query(`insert into public.company_training_included_seats (company_id, course_id, learner_id, status) values ($1, $2, $3, 'available')`, [
        companyId,
        courseId,
        await createProfile(db.query, 'Placeholder Crew Member Three'),
      ]),
    ).rejects.toThrow()
  })
})
