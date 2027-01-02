import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createCourseAnnouncementRepository } from '../course-announcement-repository'
import { createLearningEmailRepository, createLearningEmailWorker } from '../learning-email-sending'
import { createActiveMentor, createAdministrator, createProfile, createPublishedCourse, enrollLearner } from '../learning-test-fixtures'
import { createIncludedCoursesRepository } from './included-courses-repository'
import { PRIVATE_TRAINING_CONSENT_VERSION } from './private-training-rules'

/**
 * Owner review of the private training release (2 Jan 2027), fix 1: course announcements follow the same access rules
 * as opening the course. On a staff-only course only people the staff rule lets in hear an announcement (no bell notice,
 * no email for someone removed from the staff list, or when the organization's private training is off or ended); an
 * enrolment a free seat created hears it only while that seat still opens the course; the email is checked again when
 * it is sent. Public courses are unchanged. Placeholder names only.
 */

let db: TestDatabase
let sequence = 0

beforeAll(async () => {
  db = await createTestDatabase()
}, 180_000)

afterAll(async () => {
  await db?.close()
})

const announcements = () => createCourseAnnouncementRepository({ query: db.query, transaction: db.transaction })
const included = () => createIncludedCoursesRepository({ query: db.query, transaction: db.transaction })

async function organization() {
  sequence += 1
  const owner = await createProfile(db.query, 'Placeholder Org Owner')
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ($1, 'Placeholder Marine Org', $2, true) returning id`,
    [`placeholder-announce-org-${sequence}`, owner],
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
    [companyId, options.enabled ?? true, options.endsAt ?? new Date(Date.now() + 365 * 86_400_000).toISOString(), options.includes ?? false],
  )
}

/** The fixture course, moved to the organization. */
async function organizationCourse(companyId: string, owner: string, options: { staffOnly: boolean; priceMinor?: number }) {
  const trainer = await createActiveMentor(db.query)
  const course = await createPublishedCourse(db.query, trainer, { priceMinor: options.priceMinor ?? 0 })
  await db.query(
    `update public.learning_courses set company_id = $2, mentor_id = null, created_by_user_id = $3, staff_only = $4 where id = $1`,
    [course.courseId, companyId, owner, options.staffOnly],
  )
  return course
}

async function staff(companyId: string, status: 'active' | 'withdrawn' | 'removed' = 'active') {
  const profileId = await createProfile(db.query, 'Placeholder Crew Member')
  await db.query(
    `insert into public.company_training_learners (company_id, profile_id, status, consent_version, consented_at, withdrawn_at, removed_at)
     values ($1, $2, $3, $4, now(), case when $3 = 'withdrawn' then now() end, case when $3 = 'removed' then now() end)`,
    [companyId, profileId, status, PRIVATE_TRAINING_CONSENT_VERSION],
  )
  return profileId
}

async function enrol(courseId: string, learnerId: string) {
  await db.query(
    `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at) values ($1, $2, 'free', 'active', now())`,
    [courseId, learnerId],
  )
}

async function verifyEmail(profileId: string) {
  const address = `placeholder-${profileId.slice(0, 8)}@example.test`
  await db.query(
    `insert into public.identity_accounts (profile_id, provider, provider_subject, email, email_verified)
     values ($1, 'cognito', gen_random_uuid()::text, $2, true)`,
    [profileId, address],
  )
  return address
}

/** Who got the bell notice and who has an email queued for this announcement. */
async function heard(announcementId: string) {
  const notices = await db.query(
    `select recipient_id from public.notifications where notification_type = 'learning_announcement' and dedupe_key = $1`,
    [`learning_announcement:${announcementId}`],
  )
  const emails = await db.query(
    `select recipient_id from public.learning_notification_emails where kind = 'announcement' and dedupe_key like $1`,
    [`%learning_announcement:${announcementId}`],
  )
  return { notices: notices.map((row) => String(row.recipient_id)).sort(), emails: emails.map((row) => String(row.recipient_id)).sort() }
}

async function sendQueuedEmails() {
  const sendEmail = vi.fn().mockResolvedValue({ messageId: 'placeholder-message' })
  const worker = createLearningEmailWorker({
    repository: createLearningEmailRepository({ query: db.query, transaction: db.transaction }),
    resend: { sendEmail },
    siteUrl: 'https://seanshore.test',
  })
  for (let sweep = 0; sweep < 20; sweep += 1) {
    if ((await worker.runSweep(25)).claimed === 0) break
  }
  // "to subject" per email sent, so a test can tell an announcement from other learning emails to the same person.
  return sendEmail.mock.calls.map((call) => `${String(call[0].to)} ${String(call[0].subject)}`)
}

async function emailStatus(announcementId: string, recipientId: string) {
  const [row] = await db.query(
    `select status, last_error from public.learning_notification_emails where kind = 'announcement' and recipient_id = $1 and dedupe_key like $2`,
    [recipientId, `%learning_announcement:${announcementId}`],
  )
  return row ? { status: row.status, lastError: row.last_error } : null
}

describe('announcements on a staff-only course follow the staff rule', () => {
  it('reaches active and withdrawn staff, never someone removed from the staff list or an outsider with an old enrolment', async () => {
    const org = await organization()
    await privateTraining(org.companyId)
    const course = await organizationCourse(org.companyId, org.owner, { staffOnly: true })
    const active = await staff(org.companyId, 'active')
    const withdrawn = await staff(org.companyId, 'withdrawn')
    const removed = await staff(org.companyId, 'removed')
    const outsider = await createProfile(db.query, 'Placeholder Member')
    for (const person of [active, withdrawn, removed, outsider]) await enrol(course.courseId, person)

    const posted = await announcements().postAnnouncement(org.owner, course.courseId, { title: 'Drill schedule', body: 'Muster at 09:00.' })

    const expected = [active, withdrawn].sort()
    expect(await heard(posted.id)).toEqual({ notices: expected, emails: expected })
    expect(posted.recipientCount).toBe(2)
  }, 120_000)

  it('reaches no staff while the organization’s private training is switched off or has ended', async () => {
    for (const state of [{ enabled: false }, { endsAt: new Date(Date.now() - 86_400_000).toISOString() }]) {
      const org = await organization()
      await privateTraining(org.companyId)
      const course = await organizationCourse(org.companyId, org.owner, { staffOnly: true })
      const person = await staff(org.companyId, 'active')
      await enrol(course.courseId, person)
      await privateTraining(org.companyId, state)

      const posted = await announcements().postAnnouncement(org.owner, course.courseId, { title: 'Drill schedule', body: 'Muster at 09:00.' })

      expect(await heard(posted.id)).toEqual({ notices: [], emails: [] })
    }
  }, 120_000)

  it('sends no email to staff removed after the announcement was posted, and still emails the others', async () => {
    const org = await organization()
    await privateTraining(org.companyId)
    const course = await organizationCourse(org.companyId, org.owner, { staffOnly: true })
    const stays = await staff(org.companyId, 'active')
    const leaves = await staff(org.companyId, 'active')
    for (const person of [stays, leaves]) await enrol(course.courseId, person)
    const staysAddress = await verifyEmail(stays)
    const leavesAddress = await verifyEmail(leaves)

    const posted = await announcements().postAnnouncement(org.owner, course.courseId, { title: 'Drill schedule', body: 'Muster at 09:00.' })
    expect((await heard(posted.id)).emails).toEqual([stays, leaves].sort())
    await db.query(
      `update public.company_training_learners set status = 'removed', removed_at = now() where company_id = $1 and profile_id = $2`,
      [org.companyId, leaves],
    )

    const sentTo = await sendQueuedEmails()

    expect(sentTo.filter((line) => line.startsWith(staysAddress) && line.includes('Drill schedule'))).toHaveLength(1)
    expect(sentTo.filter((line) => line.startsWith(leavesAddress))).toEqual([])
    expect(await emailStatus(posted.id, stays)).toMatchObject({ status: 'sent' })
    expect(await emailStatus(posted.id, leaves)).toEqual({ status: 'skipped', lastError: 'course_access_ended' })
  }, 120_000)
})

describe('announcements to a free-seat enrolment follow the free seat', () => {
  it('reaches the person while the free seat opens the course, and neither notices nor emails them once it ends', async () => {
    const admin = await createAdministrator(db.query)
    const ours = await organization()
    await included().setPlatformCoursesCompany(admin, ours.companyId)
    const customer = await organization()
    await privateTraining(customer.companyId, { includes: true })
    const course = await organizationCourse(ours.companyId, ours.owner, { staffOnly: false, priceMinor: 49_900 })
    const person = await staff(customer.companyId, 'active')
    const address = await verifyEmail(person)
    await included().assign({ actorId: customer.owner }, customer.companyId, { courseId: course.courseId, profileIds: [person] })
    const [enrolment] = await db.query(
      `select company_included_seat_id from public.learning_enrollments where course_id = $1 and learner_id = $2`,
      [course.courseId, person],
    )
    expect(enrolment?.company_included_seat_id).toBeTruthy()

    const first = await announcements().postAnnouncement(ours.owner, course.courseId, { title: 'New module', body: 'Chapter 4 is out.' })
    expect(await heard(first.id)).toEqual({ notices: [person], emails: [person] })

    // The customer's private training is switched off before the queued email is sent, and before a second post.
    await privateTraining(customer.companyId, { enabled: false, includes: true })
    const second = await announcements().postAnnouncement(ours.owner, course.courseId, { title: 'Another module', body: 'Chapter 5 is out.' })
    expect(await heard(second.id)).toEqual({ notices: [], emails: [] })

    // The person may get other learning emails (being given the course); never the announcement.
    const sentTo = await sendQueuedEmails()
    expect(sentTo.filter((line) => line.startsWith(address) && line.includes('module'))).toEqual([])
    expect(await emailStatus(first.id, person)).toEqual({ status: 'skipped', lastError: 'course_access_ended' })
  }, 120_000)
})

describe('announcements on a public course are unchanged', () => {
  it('reaches an ordinary learner, with the bell notice and the email sent', async () => {
    const trainer = await createActiveMentor(db.query)
    const course = await createPublishedCourse(db.query, trainer)
    const learner = await enrollLearner(db.query, course.courseId, 'Placeholder Learner')
    const address = await verifyEmail(learner.learnerId)

    const posted = await announcements().postAnnouncement(trainer.userId, course.courseId, { title: 'Live Q&A', body: 'Saturday 10:00 IST.' })
    expect(await heard(posted.id)).toEqual({ notices: [learner.learnerId], emails: [learner.learnerId] })

    expect((await sendQueuedEmails()).filter((line) => line.startsWith(address) && line.includes('Live Q&A'))).toHaveLength(1)
    expect(await emailStatus(posted.id, learner.learnerId)).toMatchObject({ status: 'sent' })
  }, 120_000)
})
