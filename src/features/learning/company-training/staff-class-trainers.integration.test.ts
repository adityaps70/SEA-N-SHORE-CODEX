import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Class trainers and class managers of staff-only courses (owner, 29 Dec 2026): only approved members of the course's
 * organization may run a class; it is checked on every access, so a former member loses the class at once; a trainer
 * gets only their own class (never other classes, the staff list or reports); a course with outside trainers can't
 * become staff only until they are removed; public courses keep outside trainers. Placeholder names only.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { batchRepository, BatchError } = await import('../batches/batch-repository')
const { courseRosterRepository, StaffRosterError } = await import('../course-roster-repository')
const { sessionRepository } = await import('../sessions/session-repository')
const { utcToZonedInputs } = await import('../sessions/session-time')
const { privateTrainingRepository } = await import('./private-training-repository')
const fixtures = await import('../learning-test-fixtures')
const { RUNNER_NOT_TEAM_MEMBER_MESSAGE } = await import('../batches/batch-rules')
const { staffOnlyRefusalMessage } = await import('./private-training-rules')
const { StaffOnlyError } = await import('./private-training-repository')
const { crewRepository } = await import('./crew-repository')
const { trainingDashboardRepository } = await import('./dashboard-repository')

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

async function oneOff(actorId: string, batchId: string, startsAt: Date, title: string) {
  const { date, time } = utcToZonedInputs(startsAt, 'Asia/Kolkata')
  return sessionRepository.createOne({ actorId }, batchId, { title, description: null, date, time, timeZone: 'Asia/Kolkata', durationMinutes: 60, meetingUrl: 'https://meet.example.test/placeholder-class' })
}


async function teamMember(companyId: string, name: string, role = 'member') {
  const person = await member(name)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, $3, now())`, [companyId, person.profileId, role])
  return person
}

/** What a trainer can reach in one class (each true/false), plus the class list on their Studio home. */
async function reach(actorId: string, batchId: string, courseId: string, sessionId: string) {
  const actor = { actorId }
  const ok = (promise: Promise<unknown>) => promise.then((value) => value !== null, () => false)
  return {
    batch: await ok(batchRepository.getForStaff(actor, batchId)),
    sessions: await ok(sessionRepository.listForStaff(actor, batchId)),
    attendees: await ok(sessionRepository.attendees(actor, sessionId)),
    session: await ok(sessionRepository.getForViewer(actor, sessionId)),
    calendar: await ok(sessionRepository.batchCalendar(actor, batchId)),
    learners: await ok(courseRosterRepository.list(roster(actorId, courseId, batchId))),
    teaching: (await batchRepository.listTeaching(actorId)).some((entry) => entry.batch.id === batchId),
  }
}

const NONE = { batch: false, sessions: false, attendees: false, session: false, calendar: false, learners: false, teaching: false }
const ALL = { batch: true, sessions: true, attendees: true, session: true, calendar: true, learners: true, teaching: true }

describe('class trainers and class managers of staff-only courses', () => {
  it('refuses someone outside the organization as trainer or class manager, with the owner’s message', async () => {
    const { actor, batchA } = await world()
    const outsider = await member('Placeholder Outside Trainer')
    expect(await refusal(batchRepository.addInstructor(actor, batchA, outsider.email))).toBe('runner_not_team_member')
    expect(await refusal(batchRepository.setManager(actor, batchA, outsider.email))).toBe('runner_not_team_member')
    const [rows] = await db.query(`select count(*)::int as count from public.learning_batch_instructors where batch_id = $1`, [batchA])
    expect(Number(rows!.count)).toBe(0)
    expect(RUNNER_NOT_TEAM_MEMBER_MESSAGE).toBe("Only people on your organization's team can run a staff-only class. Add them to your team first.")
  }, 120_000)

  it('lets a team member run their own class, and takes it away at once when they leave the organization', async () => {
    const { org, actor, course, batchA } = await world()
    const colleague = await teamMember(org.companyId, 'Placeholder Team Trainer')
    expect(await batchRepository.addInstructor(actor, batchA, colleague.email)).toBe(true)
    const session = await oneOff(actor.actorId, batchA, new Date(Date.now() + DAY), 'Placeholder class session')
    await sessionRepository.attachRecording(actor, session, { kind: 'link', url: 'https://video.example.test/placeholder-recording' })
    expect(await reach(colleague.profileId, batchA, course.courseId, session)).toEqual(ALL)

    // Leaving (or being removed) deletes the membership row: nothing else has to change for the class to close.
    await db.query(`delete from public.company_members where company_id = $1 and user_id = $2`, [org.companyId, colleague.profileId])
    expect(await reach(colleague.profileId, batchA, course.courseId, session)).toEqual(NONE)

    // A membership request that is not approved is not enough either.
    await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'member', null)`, [org.companyId, colleague.profileId])
    expect(await reach(colleague.profileId, batchA, course.courseId, session)).toEqual(NONE)
  }, 120_000)

  it('the same applies to a class manager', async () => {
    const { org, actor, course, batchA } = await world()
    const lead = await teamMember(org.companyId, 'Placeholder Class Manager')
    await batchRepository.setManager(actor, batchA, lead.email)
    const session = await oneOff(actor.actorId, batchA, new Date(Date.now() + DAY), 'Placeholder class session')
    expect(await reach(lead.profileId, batchA, course.courseId, session)).toEqual(ALL)
    await db.query(`delete from public.company_members where company_id = $1 and user_id = $2`, [org.companyId, lead.profileId])
    expect(await reach(lead.profileId, batchA, course.courseId, session)).toEqual(NONE)
  }, 120_000)

  it('gives a trainer only their own class: not another class, the course, the staff list or the reports', async () => {
    const { org, actor, course, batchA, batchB } = await world()
    const colleague = await teamMember(org.companyId, 'Placeholder Team Trainer')
    await batchRepository.addInstructor(actor, batchA, colleague.email)
    const other = await oneOff(actor.actorId, batchB, new Date(Date.now() + DAY), 'Placeholder other class session')
    expect(await reach(colleague.profileId, batchB, course.courseId, other)).toEqual(NONE)

    const trainer = { actorId: colleague.profileId }
    expect(await refusal(courseRosterRepository.list(roster(colleague.profileId, course.courseId)))).not.toBe('ok')
    expect(await refusal(courseRosterRepository.staffCandidates(roster(colleague.profileId, course.courseId, batchA)))).not.toBe('ok')
    expect(await refusal(crewRepository.list(trainer, org.companyId))).not.toBe('ok')
    expect(await refusal(trainingDashboardRepository.dashboard(trainer, org.companyId))).not.toBe('ok')
    expect(await refusal(trainingDashboardRepository.exportCsv(trainer, org.companyId))).not.toBe('ok')
    expect(await privateTrainingRepository.staffOnlyPanel(colleague.profileId, course.courseId)).toBeNull()
    expect(await refusal(batchRepository.listForCourse(trainer, course.courseId))).not.toBe('ok')
  }, 120_000)

  it('refuses to make a course staff only while an outside trainer or class manager runs one of its classes, naming them', async () => {
    const org = await organization('Placeholder Marine Org')
    await db.query(
      `insert into public.company_private_training (company_id, enabled, staff_limit, video_hours_limit, ends_at) values ($1, true, 100, 25, now() + interval '1 year')`,
      [org.companyId],
    )
    const mentor = await fixtures.createActiveMentor(db.query)
    const course = await fixtures.createPublishedCourse(db.query, mentor)
    await db.query(
      `update public.learning_courses set company_id = $2, mentor_id = null, created_by_user_id = $3, access_type = 'free', price_minor = 0 where id = $1`,
      [course.courseId, org.companyId, org.admin.profileId],
    )
    const actor = { actorId: org.admin.profileId }
    await batchRepository.saveSettings(actor, course.courseId, { batchMode: 'batches', dripAnchor: 'enrolment', minAttendancePercent: null })
    const batchId = await batchRepository.create(actor, course.courseId, batchInput('Placeholder public class', null))
    const outsideTrainer = await member('Placeholder Outside Trainer')
    const outsideLead = await member('Placeholder Outside Lead')
    const insider = await teamMember(org.companyId, 'Placeholder Team Trainer')
    // A public course keeps outside trainers (unchanged), and they run the class.
    expect(await batchRepository.addInstructor(actor, batchId, outsideTrainer.email)).toBe(true)
    await batchRepository.addInstructor(actor, batchId, insider.email)
    await batchRepository.setManager(actor, batchId, outsideLead.email)
    expect(await refusal(batchRepository.getForStaff({ actorId: outsideTrainer.profileId }, batchId))).toBe('ok')

    const refused = await privateTrainingRepository.setStaffOnly(org.admin.profileId, course.courseId, true).then(() => null, (error: unknown) => error)
    expect(refused).toBeInstanceOf(StaffOnlyError)
    expect((refused as InstanceType<typeof StaffOnlyError>).code).toBe('staff_only_outside_runners')
    expect((refused as InstanceType<typeof StaffOnlyError>).names).toEqual(['Placeholder Outside Lead', 'Placeholder Outside Trainer'])
    expect(staffOnlyRefusalMessage('staff_only_outside_runners', ['Placeholder Outside Lead'])).toContain('Remove Placeholder Outside Lead from')
    const [still] = await db.query(`select staff_only from public.learning_courses where id = $1`, [course.courseId])
    expect(still?.staff_only).toBe(false)

    await batchRepository.removeInstructor(actor, batchId, outsideTrainer.profileId)
    await batchRepository.setManager(actor, batchId, null)
    expect(await privateTrainingRepository.setStaffOnly(org.admin.profileId, course.courseId, true)).toMatchObject({ changed: true })
    expect(await refusal(batchRepository.getForStaff({ actorId: insider.profileId }, batchId))).toBe('ok')
  }, 120_000)
})
