import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Live classes in staff-only courses (owner, 29 Dec 2026) against the real schema (PGlite): a batch course can be staff
 * only; staff cannot pick a class themselves; training managers add their staff to a batch by email or from the staff
 * list (only staff who accepted the sharing terms, never an invitation, within the batch's seats); and only the
 * course's staff in that batch (and the course team) open its sessions, meeting link and recording. Placeholder
 * names and example.test addresses only.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { batchRepository, BatchError } = await import('../batches/batch-repository')
const { enrollmentRepository } = await import('../enrollment-repository')
const { courseRosterRepository, courseInvitationClaims, StaffRosterError } = await import('../course-roster-repository')
const { sessionRepository } = await import('../sessions/session-repository')
const { sweepSessionReminders } = await import('../sessions/session-reminders')
const { createLearnerCourseRepository } = await import('../learner-course-repository')
const { createMobileLiveSessions } = await import('@/features/mobile-api/live-sessions')
const { utcToZonedInputs } = await import('../sessions/session-time')
const { staffCoursesRepository } = await import('./staff-courses-repository')
const { privateTrainingRepository } = await import('./private-training-repository')
const { PRIVATE_TRAINING_CONSENT_VERSION } = await import('./private-training-rules')
const fixtures = await import('../learning-test-fixtures')

beforeAll(async () => {
  db = await createTestDatabase()
}, 180_000)

afterAll(async () => {
  await db?.close()
})

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
let sequence = 0

async function member(name: string) {
  sequence += 1
  const profileId = await fixtures.createProfile(db.query, name)
  const email = `crew-${String(sequence).padStart(3, '0')}@example.test`
  await db.query(
    `insert into public.identity_accounts (profile_id, provider, provider_subject, email, email_verified) values ($1, 'cognito', $2, $3, true)`,
    [profileId, `placeholder-sub-${sequence}`, email],
  )
  return { profileId, email }
}

async function organization(name: string) {
  sequence += 1
  const admin = await member(`${name} Admin`)
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ($1, $2, $3, true) returning id`,
    [`placeholder-live-org-${sequence}`, name, admin.profileId],
  )
  const companyId = String(company!.id)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'administrator', now())`, [companyId, admin.profileId])
  return { companyId, admin }
}

async function staff(companyId: string, name: string, options: { status?: 'active' | 'withdrawn' | 'removed'; consent?: string; vessel?: string | null } = {}) {
  const person = await member(name)
  const status = options.status ?? 'active'
  await db.query(
    `insert into public.company_training_learners (company_id, profile_id, status, consent_version, consented_at, withdrawn_at, removed_at, vessel)
     values ($1, $2, $3, $4, now(), case when $3 = 'withdrawn' then now() end, case when $3 = 'removed' then now() end, $5)`,
    [companyId, person.profileId, status, options.consent ?? PRIVATE_TRAINING_CONSENT_VERSION, options.vessel ?? null],
  )
  return person
}

function batchInput(title: string, seatLimit: number | null) {
  return {
    title, startsAt: new Date(Date.now() - 2 * DAY).toISOString(), endsAt: new Date(Date.now() + 30 * DAY).toISOString(),
    seatLimit, timeZone: 'Asia/Kolkata', enrolmentOpen: true, status: 'running' as const,
  }
}

/** An organization with private training on, a published free batch course made staff only, and two batches. */
async function world() {
  const org = await organization('Placeholder Marine Org')
  const manager = await member('Placeholder Training Manager')
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'lms_manager', now())`, [org.companyId, manager.profileId])
  await db.query(
    `insert into public.company_private_training (company_id, enabled, staff_limit, video_hours_limit, ends_at) values ($1, true, 100, 25, now() + interval '1 year')`,
    [org.companyId],
  )
  const trainer = await fixtures.createActiveMentor(db.query)
  const course = await fixtures.createPublishedCourse(db.query, trainer)
  await db.query(
    `update public.learning_courses set company_id = $2, mentor_id = null, created_by_user_id = $3, access_type = 'free', price_minor = 0 where id = $1`,
    [course.courseId, org.companyId, org.admin.profileId],
  )
  const actor = { actorId: manager.profileId }
  await batchRepository.saveSettings(actor, course.courseId, { batchMode: 'batches', dripAnchor: 'enrolment', minAttendancePercent: null })
  const staffOnly = await privateTrainingRepository.setStaffOnly(manager.profileId, course.courseId, true)
  const batchA = await batchRepository.create(actor, course.courseId, batchInput('Placeholder January class', 3))
  const batchB = await batchRepository.create(actor, course.courseId, batchInput('Placeholder February class', null))
  return { org, manager, actor, course, batchA, batchB, staffOnly }
}

function roster(actorId: string, courseId: string, batchId: string | null = null) {
  return { actorId, courseId, batchId }
}

function refusal(promise: Promise<unknown>) {
  return promise.then(
    () => 'ok',
    (error: unknown) => (error instanceof StaffRosterError || error instanceof BatchError ? error.code : error instanceof Error ? error.message : String(error)),
  )
}

async function enrolmentCount(courseId: string) {
  const [row] = await db.query(`select count(*)::int as count from public.learning_enrollments where course_id = $1`, [courseId])
  return Number(row!.count)
}

async function oneOff(actorId: string, batchId: string, startsAt: Date, title: string) {
  const { date, time } = utcToZonedInputs(startsAt, 'Asia/Kolkata')
  return sessionRepository.createOne({ actorId }, batchId, { title, description: null, date, time, timeZone: 'Asia/Kolkata', durationMinutes: 60, meetingUrl: 'https://meet.example.test/placeholder-class' })
}

describe('staff-only batch courses', () => {
  it('a batch course can be staff only; staff wait for a class and cannot start it themselves', async () => {
    const { org, course, staffOnly, batchA } = await world()
    expect(staffOnly).toEqual({ changed: true })
    const crew = await staff(org.companyId, 'Placeholder Crew Member')
    // Choosing a class through the public course page is closed too.
    await expect(enrollmentRepository.enrollFreeCourse(crew.profileId, course.courseId, batchA)).rejects.toThrow('course_not_enrollable')

    const [entry] = await staffCoursesRepository.staffTrainingForMember(crew.profileId)
    expect(entry!.courses).toEqual([{ courseId: course.courseId, slug: course.slug, title: expect.any(String), state: 'not_started', batchMode: 'batches', batch: null }])
    await expect(staffCoursesRepository.startStaffCourse(crew.profileId, course.courseId)).rejects.toMatchObject({ code: 'staff_course_class_only' })
    expect(await enrolmentCount(course.courseId)).toBe(0)
  }, 120_000)
})

describe('training managers add staff to a batch by email', () => {
  it('enrols staff (sharing or not) into the batch and refuses everyone else with the same answer, sending no invitation', async () => {
    const { org, manager, course, batchA } = await world()
    const sharing = await staff(org.companyId, 'Placeholder Crew Sharing')
    const notSharing = await staff(org.companyId, 'Placeholder Crew Not Sharing', { status: 'withdrawn' })
    const firstTerms = await staff(org.companyId, 'Placeholder Crew First Terms', { consent: 'company-training-v1' })
    const removed = await staff(org.companyId, 'Placeholder Crew Removed', { status: 'removed' })
    const ordinary = await member('Placeholder Ordinary Member')
    const other = await organization('Placeholder Other Org')
    const access = roster(manager.profileId, course.courseId, batchA)

    expect(await courseRosterRepository.enrolByEmail(access, sharing.email)).toMatchObject({ kind: 'enrolled' })
    expect(await courseRosterRepository.enrolByEmail(access, notSharing.email)).toMatchObject({ kind: 'enrolled' })
    expect(await courseRosterRepository.enrolByEmail(access, sharing.email)).toMatchObject({ kind: 'already_enrolled' })
    for (const email of [firstTerms.email, removed.email, ordinary.email, other.admin.email, 'not-a-member-yet@example.test']) {
      expect(await refusal(courseRosterRepository.enrolByEmail(access, email))).toBe('not_staff')
    }
    expect(await refusal(courseRosterRepository.enrolByEmail(roster(manager.profileId, course.courseId, null), sharing.email))).toBe('batch_required')

    const rows = await db.query(`select learner_id, batch_id, enrollment_source from public.learning_enrollments where course_id = $1 order by learner_id`, [course.courseId])
    expect(rows.map((row) => String(row.learner_id)).sort()).toEqual([sharing.profileId, notSharing.profileId].sort())
    expect(rows.every((row) => String(row.batch_id) === batchA && row.enrollment_source === 'trainer')).toBe(true)
    const [invitations] = await db.query(`select count(*)::int as count from public.learning_course_invitations where course_id = $1`, [course.courseId])
    expect(Number(invitations!.count)).toBe(0)

    // My Learning: the class and its dates, and Continue (starting again just opens it).
    const [entry] = await staffCoursesRepository.staffTrainingForMember(sharing.profileId)
    expect(entry!.courses[0]).toMatchObject({
      state: 'in_progress', batchMode: 'batches',
      batch: { title: 'Placeholder January class', startsAt: expect.any(String), endsAt: expect.any(String), timeZone: 'Asia/Kolkata' },
    })
    expect(await staffCoursesRepository.startStaffCourse(sharing.profileId, course.courseId)).toEqual({ slug: course.slug, alreadyEnrolled: true })
  }, 120_000)

  it('never turns an old invitation into an enrolment on a staff-only course', async () => {
    const { org, manager, course, batchA } = await world()
    const crew = await staff(org.companyId, 'Placeholder Crew Member')
    await db.query(
      `insert into public.learning_course_invitations (course_id, email, invited_by, batch_id) values ($1, $2, $3, $4)`,
      [course.courseId, crew.email, manager.profileId, batchA],
    )
    expect(await courseInvitationClaims.forProfile(crew.profileId)).toBe(0)
    expect(await courseInvitationClaims.sweep()).toBe(0)
    expect(await enrolmentCount(course.courseId)).toBe(0)
  }, 120_000)

  it('refuses when private training is off, and only the course managers can add', async () => {
    const { org, manager, course, batchA } = await world()
    const crew = await staff(org.companyId, 'Placeholder Crew Member')
    const instructor = await member('Placeholder Batch Instructor')
    // Only the organization's own team may run a staff-only class (owner, 29 Dec): the instructor is a team member.
    await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'member', now())`, [org.companyId, instructor.profileId])
    expect(await batchRepository.addInstructor({ actorId: manager.profileId }, batchA, instructor.email)).toBe(true)
    expect(await refusal(courseRosterRepository.enrolByEmail(roster(instructor.profileId, course.courseId, batchA), crew.email))).toBe('course_not_found')
    expect(await refusal(courseRosterRepository.addStaff(roster(crew.profileId, course.courseId, batchA), [crew.profileId]))).toBe('course_not_found')
    expect(await refusal(courseRosterRepository.staffCandidates(roster(instructor.profileId, course.courseId)))).toBe('course_not_found')

    await db.query(`update public.company_private_training set enabled = false where company_id = $1`, [org.companyId])
    expect(await refusal(courseRosterRepository.enrolByEmail(roster(manager.profileId, course.courseId, batchA), crew.email))).toBe('course_not_enrollable')
    expect(await refusal(courseRosterRepository.addStaff(roster(manager.profileId, course.courseId, batchA), [crew.profileId]))).toBe('course_not_enrollable')
    expect(await enrolmentCount(course.courseId)).toBe(0)
  }, 120_000)
})

describe('"Add from staff list"', () => {
  it('lists eligible staff not on the course, searches, and adds several in one go within the seats, audited with counts', async () => {
    const { org, manager, course, batchA, batchB } = await world()
    const first = await staff(org.companyId, 'Placeholder Crew Alpha', { vessel: 'MT Placeholder Star' })
    const second = await staff(org.companyId, 'Placeholder Crew Bravo', { status: 'withdrawn' })
    const third = await staff(org.companyId, 'Placeholder Crew Charlie')
    await staff(org.companyId, 'Placeholder Crew First Terms', { consent: 'company-training-v1' })
    await staff(org.companyId, 'Placeholder Crew Removed', { status: 'removed' })
    const ordinary = await member('Placeholder Ordinary Member')
    const access = roster(manager.profileId, course.courseId)

    // Batch A has 3 seats; one taken by email first.
    await courseRosterRepository.enrolByEmail({ ...access, batchId: batchA }, first.email)
    const listed = await courseRosterRepository.staffCandidates(access)
    expect(listed!.candidates.map((candidate) => candidate.name)).toEqual(['Placeholder Crew Bravo', 'Placeholder Crew Charlie'])
    expect(listed!.candidates[0]).toMatchObject({ profileId: second.profileId, sharing: 'withdrawn' })
    expect(listed!.waitingForConsent).toBe(1)
    expect(listed!.more).toBe(false)
    expect((await courseRosterRepository.staffCandidates(access, 'charl'))!.candidates.map((candidate) => candidate.profileId)).toEqual([third.profileId])
    expect((await courseRosterRepository.staffCandidates(access, '%'))!.candidates).toEqual([])

    // Two seats left in A: three new people are refused as a whole.
    const fourth = await staff(org.companyId, 'Placeholder Crew Delta')
    expect(await refusal(courseRosterRepository.addStaff({ ...access, batchId: batchA }, [second.profileId, third.profileId, fourth.profileId]))).toBe('seats')
    expect(await enrolmentCount(course.courseId)).toBe(1)
    expect(await refusal(courseRosterRepository.addStaff(access, [second.profileId]))).toBe('batch_required')

    const outcome = await courseRosterRepository.addStaff({ ...access, batchId: batchA }, [second.profileId, third.profileId, first.profileId, ordinary.profileId, second.profileId])
    expect(outcome).toEqual({ added: 2, alreadyEnrolled: 1, notStaff: 1 })
    const inA = await db.query(`select learner_id from public.learning_enrollments where batch_id = $1`, [batchA])
    expect(inA.map((row) => String(row.learner_id)).sort()).toEqual([first.profileId, second.profileId, third.profileId].sort())
    const [audit] = await db.query(
      `select metadata from public.audit_events where actor_id = $1 and action = 'learning.roster_staff_added' order by created_at desc limit 1`,
      [manager.profileId],
    )
    expect(audit!.metadata).toEqual({ added: 2, alreadyEnrolled: 1, notStaff: 1 })
    // A is full now; B has no limit.
    expect(await refusal(courseRosterRepository.addStaff({ ...access, batchId: batchA }, [fourth.profileId]))).toBe('full')
    expect(await courseRosterRepository.addStaff({ ...access, batchId: batchB }, [fourth.profileId])).toEqual({ added: 1, alreadyEnrolled: 0, notStaff: 0 })
    expect((await courseRosterRepository.staffCandidates(access))!.candidates).toEqual([])
    const notified = await db.query(`select recipient_id from public.notifications where recipient_id = any($1::uuid[]) and notification_type::text = 'learning_enrolled'`, [[second.profileId, third.profileId, fourth.profileId]])
    expect(new Set(notified.map((row) => String(row.recipient_id))).size).toBe(3)
  }, 120_000)

  it('is only for staff-only courses', async () => {
    const trainer = await fixtures.createActiveMentor(db.query)
    const publicCourse = await fixtures.createPublishedCourse(db.query, trainer)
    const access = roster(trainer.userId, publicCourse.courseId)
    expect(await courseRosterRepository.staffCandidates(access)).toBeNull()
    expect(await refusal(courseRosterRepository.addStaff(access, [trainer.userId]))).toBe('not_staff_only')
  }, 120_000)
})

describe('sessions, meeting link and recording of a staff-only batch', () => {
  it('opens only for the course staff in that batch and the course team; everyone else gets nothing', async () => {
    const { org, manager, course, batchA, batchB } = await world()
    const inA = await staff(org.companyId, 'Placeholder Crew In A')
    const notSharingInA = await staff(org.companyId, 'Placeholder Crew Not Sharing', { status: 'withdrawn' })
    const removedLater = await staff(org.companyId, 'Placeholder Crew Removed Later')
    const inB = await staff(org.companyId, 'Placeholder Crew In B')
    const ordinary = await member('Placeholder Ordinary Member')
    const other = await organization('Placeholder Other Org')
    const access = roster(manager.profileId, course.courseId)
    await courseRosterRepository.addStaff({ ...access, batchId: batchA }, [inA.profileId, notSharingInA.profileId, removedLater.profileId])
    await courseRosterRepository.addStaff({ ...access, batchId: batchB }, [inB.profileId])
    // Enrolled by mistake, straight into batch A: an ordinary member and another organization's admin.
    for (const mistaken of [ordinary.profileId, other.admin.profileId]) {
      await db.query(
        `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at, batch_id) values ($1, $2, 'admin', 'active', now(), $3)`,
        [course.courseId, mistaken, batchA],
      )
    }
    // Removed from the staff list after joining the class.
    await db.query(`update public.company_training_learners set status = 'removed', removed_at = now() where profile_id = $1`, [removedLater.profileId])

    const live = await oneOff(manager.profileId, batchA, new Date(Date.now() - 10 * MINUTE), 'Placeholder live class')
    await sessionRepository.attachRecording({ actorId: manager.profileId }, live, { kind: 'link', url: 'https://video.example.test/placeholder-recording' })
    const inBatchB = await oneOff(manager.profileId, batchB, new Date(Date.now() + 2 * HOUR), 'Placeholder February session')

    const learnerCourses = createLearnerCourseRepository({ query: db.query })
    const mobile = createMobileLiveSessions({
      upcomingForLearner: (learnerId) => sessionRepository.upcomingForLearner(learnerId, 20),
      getLearnerCourse: (learnerId, slug) => learnerCourses.getLearnerCourse(learnerId, slug),
      listForLearner: (learnerId, courseId) => sessionRepository.listForLearner(learnerId, courseId),
      getForViewer: (viewer, sessionId) => sessionRepository.getForViewer(viewer, sessionId),
      recordJoin: (learnerId, enrollmentId, sessionId) => sessionRepository.recordJoin(learnerId, enrollmentId, sessionId),
      readUrl: async (path) => `https://media.example.test/${path}`,
    })
    const user = (id: string) => ({ id, cognitoSub: `placeholder-${id}`, email: 'crew-000@example.test' })

    // Staff in the batch (sharing or "Not sharing"): sessions, Join (meeting link) and the recording.
    for (const person of [inA, notSharingInA]) {
      const found = await sessionRepository.getForViewer({ actorId: person.profileId }, live)
      expect(found).toMatchObject({ isStaff: false, enrollmentId: expect.any(String), session: { meetingUrl: 'https://meet.example.test/placeholder-class' } })
      expect((await sessionRepository.listForLearner(person.profileId, course.courseId))?.sessions.map((session) => session.id)).toEqual([live])
      expect((await sessionRepository.upcomingForLearner(person.profileId)).map((session) => session.id)).toEqual([live])
      expect(await sessionRepository.batchCalendar({ actorId: person.profileId }, batchA)).not.toBeNull()
      expect(await (await mobile.join(user(person.profileId), live)).json()).toEqual({ meetingUrl: 'https://meet.example.test/placeholder-class' })
      expect(await (await mobile.recording(user(person.profileId), live)).json()).toEqual({ url: 'https://video.example.test/placeholder-recording' })
      expect((await mobile.course(user(person.profileId), course.slug)).status).toBe(200)
    }

    // Removed staff, an ordinary member enrolled by mistake, and another organization's admin (enrolled by mistake).
    for (const person of [removedLater, ordinary, other.admin]) {
      expect(await sessionRepository.getForViewer({ actorId: person.profileId }, live)).toBeNull()
      expect(await sessionRepository.listForLearner(person.profileId, course.courseId)).toBeNull()
      expect(await sessionRepository.upcomingForLearner(person.profileId)).toEqual([])
      expect(await sessionRepository.batchCalendar({ actorId: person.profileId }, batchA)).toBeNull()
      expect(await sessionRepository.certificateAttendance(person.profileId, course.courseId)).toBeNull()
      expect((await mobile.join(user(person.profileId), live)).status).toBe(404)
      expect((await mobile.recording(user(person.profileId), live)).status).toBe(404)
      expect((await mobile.course(user(person.profileId), course.slug)).status).toBe(404)
    }

    // Staff not in a batch do not see another batch's sessions (the batch rule stays).
    expect(await sessionRepository.getForViewer({ actorId: inB.profileId }, live)).toBeNull()
    expect(await sessionRepository.batchCalendar({ actorId: inB.profileId }, batchA)).toBeNull()
    expect((await mobile.join(user(inB.profileId), live)).status).toBe(404)
    expect((await sessionRepository.listForLearner(inB.profileId, course.courseId))?.sessions.map((session) => session.id)).toEqual([inBatchB])
    expect(await sessionRepository.getForViewer({ actorId: inA.profileId }, inBatchB)).toBeNull()

    // The course team opens it as staff; batch instructors run their own batch only.
    expect(await sessionRepository.getForViewer({ actorId: manager.profileId }, live)).toMatchObject({ isStaff: true, enrollmentId: null })
    expect(await sessionRepository.getForViewer({ actorId: org.admin.profileId }, live)).toMatchObject({ isStaff: true })
    expect(await sessionRepository.getForViewer({ actorId: other.admin.profileId }, inBatchB)).toBeNull()

    // Attendance: Join was recorded for staff; the trainer marks it; mistaken enrolments cannot join.
    const [joined] = await db.query(`select first_joined_at, join_count from public.learning_session_attendance where session_id = $1 and learner_id = $2`, [live, inA.profileId])
    expect(joined).toMatchObject({ join_count: 1 })
    const [mistakenJoins] = await db.query(
      `select count(*)::int as count from public.learning_session_attendance where session_id = $1 and learner_id = any($2::uuid[])`,
      [live, [ordinary.profileId, other.admin.profileId, removedLater.profileId]],
    )
    expect(Number(mistakenJoins!.count)).toBe(0)
    expect(await sessionRepository.mark({ actorId: manager.profileId }, live, { joinedPresent: true })).toBe(2)
    const learner = await sessionRepository.listForLearner(inA.profileId, course.courseId)
    expect(learner!.sessions[0]).toMatchObject({ mark: 'present', joined: true })
    const attendees = await sessionRepository.attendees({ actorId: manager.profileId }, live)
    expect(attendees.attendees.find((row) => row.learnerId === inA.profileId)).toMatchObject({ mark: 'present', joinCount: 1 })

    // When private training ends, the staff lose the class too.
    await db.query(`update public.company_private_training set ends_at = now() - interval '1 minute' where company_id = $1`, [org.companyId])
    expect(await sessionRepository.getForViewer({ actorId: inA.profileId }, live)).toBeNull()
    expect((await mobile.recording(user(inA.profileId), live)).status).toBe(404)
  }, 180_000)

  it('sends session reminders only to the course staff in the batch', async () => {
    const { org, manager, course, batchA } = await world()
    const inA = await staff(org.companyId, 'Placeholder Crew In A')
    const removedLater = await staff(org.companyId, 'Placeholder Crew Removed Later')
    const ordinary = await member('Placeholder Ordinary Member')
    await courseRosterRepository.addStaff({ ...roster(manager.profileId, course.courseId), batchId: batchA }, [inA.profileId, removedLater.profileId])
    await db.query(
      `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at, batch_id) values ($1, $2, 'admin', 'active', now(), $3)`,
      [course.courseId, ordinary.profileId, batchA],
    )
    await db.query(`update public.company_training_learners set status = 'removed', removed_at = now() where profile_id = $1`, [removedLater.profileId])
    // A fixed clock far from every other fixture, so the sweep sees only this session.
    const NOW = new Date('2031-06-10T06:00:00.000Z')
    await db.query(`update public.company_private_training set ends_at = '2032-01-01T00:00:00Z' where company_id = $1`, [org.companyId])
    const session = await oneOff(manager.profileId, batchA, new Date(NOW.getTime() + 20 * HOUR), 'Placeholder reminder class')

    await sweepSessionReminders(db.query, NOW)
    const reminded = await db.query(`select recipient_id from public.notifications where dedupe_key like $1`, [`learning_session_reminder:${session}:%`])
    expect(reminded.map((row) => String(row.recipient_id))).toEqual([inA.profileId])
  }, 120_000)
})
