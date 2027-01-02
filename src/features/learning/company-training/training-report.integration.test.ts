import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Company private training, the training report (owner, 29 Dec 2026), against the real schema (PGlite): progress only
 * for staff who share under consent v2 (staff-only courses) or share at all (seat courses, the v1 rule); "Not sharing"
 * rows with nothing in them; a row for every sharing staff member on every live staff-only course ("Not started", or
 * "Not in a class yet" on a class course, when they have not opened it); removed staff left out; the best quiz score; certificates; only the organization's own
 * training managers; and the export audited with its row count. Placeholder data only.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { coursePaymentRepository } = await import('../course-payment-repository')
const { createPrivateTrainingRepository } = await import('./private-training-repository')
const { PRIVATE_TRAINING_CONSENT_VERSION } = await import('./private-training-rules')
const { NO_REPORT_FILTERS, REPORT_CSV_HEADER } = await import('./report-rules')
const { createTrainingReportRepository } = await import('./report-repository')
const { seatRepository } = await import('./seat-repository')
const fixtures = await import('../learning-test-fixtures')

beforeAll(async () => {
  db = await createTestDatabase()
}, 180_000)

afterAll(async () => {
  await db?.close()
})

let sequence = 0
const reports = () => createTrainingReportRepository({ query: db.query, transaction: db.transaction })

async function organization() {
  sequence += 1
  const owner = await fixtures.createProfile(db.query, `Placeholder Training Manager ${sequence}`)
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ($1, 'Placeholder Marine Org', $2, true) returning id`,
    [`placeholder-report-org-${sequence}`, owner],
  )
  const companyId = String(company!.id)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'owner', now())`, [companyId, owner])
  await db.query(
    `insert into public.company_private_training (company_id, enabled, staff_limit, video_hours_limit, ends_at) values ($1, true, 100, 25, now() + interval '1 year')`,
    [companyId],
  )
  return { companyId, owner }
}

async function staffOnlyCourse(companyId: string, owner: string, title: string) {
  const trainer = await fixtures.createActiveMentor(db.query)
  const course = await fixtures.createPublishedCourse(db.query, trainer)
  await db.query(
    `update public.learning_courses set company_id = $2, mentor_id = null, created_by_user_id = $3, access_type = 'free', price_minor = 0, title = $4 where id = $1`,
    [course.courseId, companyId, owner, title],
  )
  await createPrivateTrainingRepository({ query: db.query, transaction: db.transaction }).setStaffOnly(owner, course.courseId, true)
  return course
}

async function staff(
  companyId: string,
  name: string,
  options: { status?: 'active' | 'withdrawn' | 'removed'; consentVersion?: string; vessel?: string | null; rank?: string | null } = {},
) {
  const profileId = await fixtures.createProfile(db.query, name)
  const status = options.status ?? 'active'
  await db.query(
    `insert into public.company_training_learners (company_id, profile_id, status, consent_version, consented_at, withdrawn_at, removed_at, vessel, rank)
     values ($1, $2, $3, $4, now(), case when $3 = 'withdrawn' then now() end, case when $3 = 'removed' then now() end, $5, $6)`,
    [companyId, profileId, status, options.consentVersion ?? PRIVATE_TRAINING_CONSENT_VERSION, options.vessel ?? null, options.rank ?? null],
  )
  return profileId
}

async function enrol(courseId: string, learnerId: string) {
  const [row] = await db.query(
    `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at) values ($1, $2, 'free', 'active', now()) returning id`,
    [courseId, learnerId],
  )
  return String(row!.id)
}

async function quizAttempts(course: { quiz: { quizId: string } | null }, enrollmentId: string, learnerId: string, percentages: number[]) {
  if (!course.quiz) throw new Error('the fixture course has a quiz')
  for (const [index, percentage] of percentages.entries()) {
    await db.query(
      `insert into public.learning_quiz_attempts (quiz_id, enrollment_id, learner_id, score, total_questions, percentage, pass_percentage, passed, attempt_number)
       values ($1, $2, $3, $4, 10, $5, 70, $6, $7)`,
      [course.quiz.quizId, enrollmentId, learnerId, Math.round(percentage / 10), percentage, percentage >= 70, index + 1],
    )
  }
}

async function complete(course: { courseId: string }, enrollmentId: string, learnerId: string, certificate: { number: string; expiresAt: string }) {
  await db.query(`update public.learning_enrollments set status = 'completed', completed_at = '2026-11-20T06:00:00Z' where id = $1`, [enrollmentId])
  await db.query(
    `insert into public.learning_certificates (enrollment_id, course_id, learner_id, certificate_number, learner_name, course_title, mentor_name, completed_at, expires_at)
     values ($1, $2, $3, $4, 'Placeholder Crew Member', 'Placeholder Course', 'Placeholder Trainer', '2026-11-20T06:00:00Z', $5)`,
    [enrollmentId, course.courseId, learnerId, certificate.number, certificate.expiresAt],
  )
}

describe('the private training report', () => {
  it('shows progress only for staff who share under v2, "Not sharing" rows empty, and never removed staff', async () => {
    const { companyId, owner } = await organization()
    const bridge = await staffOnlyCourse(companyId, owner, 'Placeholder Bridge Procedures')
    const cargo = await staffOnlyCourse(companyId, owner, 'Placeholder Cargo Handling')

    const sharing = await staff(companyId, 'Placeholder Alpha Crew', { vessel: 'MV Placeholder One', rank: 'Master' })
    const finished = await staff(companyId, 'Placeholder Bravo Crew', { vessel: 'MV Placeholder Two', rank: 'Chief Officer' })
    const stopped = await staff(companyId, 'Placeholder Charlie Crew', { status: 'withdrawn', vessel: 'MV Placeholder One', rank: 'Bosun' })
    const oldConsent = await staff(companyId, 'Placeholder Delta Crew', { consentVersion: 'company-training-v1', vessel: 'MV Placeholder Two' })
    const removed = await staff(companyId, 'Placeholder Echo Crew', { status: 'removed', vessel: 'MV Placeholder One' })
    const notOnList = await fixtures.createProfile(db.query, 'Placeholder Foxtrot Member')

    // Alpha: 2 of 6 lessons in the bridge course (33 %), three quiz attempts; the best is not the latest.
    const alphaBridge = await enrol(bridge.courseId, sharing)
    await fixtures.completeLessons(db.query, alphaBridge, [bridge.lessons.intro!, bridge.lessons.video!])
    await quizAttempts(bridge, alphaBridge, sharing, [40, 90, 60])
    // Bravo: completed the cargo course with a certificate.
    const bravoCargo = await enrol(cargo.courseId, finished)
    await quizAttempts(cargo, bravoCargo, finished, [80])
    await complete(cargo, bravoCargo, finished, { number: 'SNS-2026-ABCDEF123456', expiresAt: '2028-11-20T06:00:00Z' })
    // Charlie stopped sharing but kept going; Echo was removed; Foxtrot is not on the list.
    const charlieBridge = await enrol(bridge.courseId, stopped)
    await fixtures.completeLessons(db.query, charlieBridge, [bridge.lessons.intro!, bridge.lessons.video!, bridge.lessons.checklist!])
    await quizAttempts(bridge, charlieBridge, stopped, [100])
    await complete(bridge, charlieBridge, stopped, { number: 'SNS-2026-0123456789AB', expiresAt: '2028-11-20T06:00:00Z' })
    const echoBridge = await enrol(bridge.courseId, removed)
    await fixtures.completeLessons(db.query, echoBridge, [bridge.lessons.intro!])
    await enrol(bridge.courseId, notOnList)

    const report = await reports().report({ actorId: owner }, companyId, NO_REPORT_FILTERS)
    const ids = new Set(report.rows.map((row) => row.profileId))
    expect(ids.has(removed)).toBe(false)
    expect(ids.has(notOnList)).toBe(false)

    // Sharing staff get a row for every live staff-only course; one they have not opened is "Not started", empty.
    const notOpened = { status: 'not_started', progress: null, bestQuizScore: null, completedAt: null, certificateNumber: null, certificateExpiresAt: null }
    expect(report.rows.filter((row) => row.profileId === sharing)).toEqual([{
      profileId: sharing, name: 'Placeholder Alpha Crew', rank: 'Master', vessel: 'MV Placeholder One',
      courseId: bridge.courseId, courseTitle: 'Placeholder Bridge Procedures', courseKind: 'staff_only', dueDate: null,
      status: 'in_progress', progress: 33, bestQuizScore: 90, completedAt: null, certificateNumber: null, certificateExpiresAt: null,
    }, expect.objectContaining({ courseId: cargo.courseId, ...notOpened })])
    expect(report.rows.filter((row) => row.profileId === finished)).toEqual([
      expect.objectContaining({ courseId: bridge.courseId, ...notOpened }),
      expect.objectContaining({
        courseId: cargo.courseId, status: 'completed', progress: 100, bestQuizScore: 80,
        completedAt: '2026-11-20T06:00:00.000Z', certificateNumber: 'SNS-2026-ABCDEF123456', certificateExpiresAt: '2028-11-20T06:00:00.000Z',
      }),
    ])

    // Not sharing: one row per live staff-only course (so the report never tells whether they opened one), all empty.
    for (const person of [stopped, oldConsent]) {
      const rows = report.rows.filter((row) => row.profileId === person)
      expect(rows.map((row) => row.courseId).sort()).toEqual([bridge.courseId, cargo.courseId].sort())
      for (const row of rows) {
        expect(row).toMatchObject({ status: 'not_sharing', progress: null, bestQuizScore: null, completedAt: null, certificateNumber: null, certificateExpiresAt: null })
      }
    }
    expect(report.rows.find((row) => row.profileId === stopped)).toMatchObject({ vessel: 'MV Placeholder One', rank: 'Bosun' })
    expect(report.counts).toEqual({ total: 8, not_started: 2, not_in_class: 0, in_progress: 1, completed: 1, not_sharing: 4 })
    expect(report).toMatchObject({ matching: 8, page: 1, pageCount: 1 })
    expect(report.options.courses.map((course) => course.title)).toEqual(['Placeholder Bridge Procedures', 'Placeholder Cargo Handling'])
    expect(report.options.vessels).toEqual(['MV Placeholder One', 'MV Placeholder Two'])
    expect(report.options.ranks).toEqual(['Bosun', 'Chief Officer', 'Master'])

    // Filters: course, status, vessel and rank; the counts leave the status filter out.
    const bridgeOnly = await reports().report({ actorId: owner }, companyId, { ...NO_REPORT_FILTERS, courseId: bridge.courseId })
    expect(bridgeOnly.rows.map((row) => row.profileId).sort()).toEqual([sharing, finished, stopped, oldConsent].sort())
    const notSharing = await reports().report({ actorId: owner }, companyId, { ...NO_REPORT_FILTERS, status: 'not_sharing' })
    expect(notSharing).toMatchObject({ matching: 4, counts: { total: 8, not_sharing: 4 } })
    expect(notSharing.rows.every((row) => row.status === 'not_sharing')).toBe(true)
    const vessel = await reports().report({ actorId: owner }, companyId, { ...NO_REPORT_FILTERS, vessel: 'MV Placeholder Two', rank: 'Chief Officer' })
    expect(vessel.rows.map((row) => [row.profileId, row.courseId])).toEqual([[finished, bridge.courseId], [finished, cargo.courseId]])
    expect((await reports().report({ actorId: owner }, companyId, NO_REPORT_FILTERS, 2)).rows).toEqual([])
  }, 180_000)

  it('shows "Not started" and "Not in a class yet" to a sharing staff member who has opened nothing', async () => {
    const { companyId, owner } = await organization()
    const drill = await staffOnlyCourse(companyId, owner, 'Placeholder Fire Drill')
    const live = await staffOnlyCourse(companyId, owner, 'Placeholder Live Navigation Class')
    await db.query(`update public.learning_courses set batch_mode = 'batches' where id = $1`, [live.courseId])
    const [batch] = await db.query(
      `insert into public.learning_course_batches (course_id, title, starts_at) values ($1, 'Placeholder January Class', now() + interval '7 days') returning id`,
      [live.courseId],
    )

    // November has opened nothing at all.
    const newcomer = await staff(companyId, 'Placeholder November Crew', { vessel: 'MV Placeholder Six', rank: 'Third Officer' })
    // Oscar is in a class (no lesson done yet) and 2 of 6 lessons into the drill.
    const inClass = await staff(companyId, 'Placeholder Oscar Crew', { vessel: 'MV Placeholder Six' })
    const oscarDrill = await enrol(drill.courseId, inClass)
    await fixtures.completeLessons(db.query, oscarDrill, [drill.lessons.intro!, drill.lessons.video!])
    const oscarClass = await enrol(live.courseId, inClass)
    await db.query(`update public.learning_enrollments set batch_id = $2 where id = $1`, [oscarClass, String(batch!.id)])
    // Papa has an enrolment on the class course but no class, and lost access to the drill (revoked).
    const noClass = await staff(companyId, 'Placeholder Papa Crew', { vessel: 'MV Placeholder Seven' })
    await enrol(live.courseId, noClass)
    const papaDrill = await enrol(drill.courseId, noClass)
    await fixtures.completeLessons(db.query, papaDrill, [drill.lessons.intro!])
    await db.query(`update public.learning_enrollments set status = 'revoked' where id = $1`, [papaDrill])
    // Quebec stopped sharing: "Not sharing" on both, never "Not in a class yet".
    const stopped = await staff(companyId, 'Placeholder Quebec Crew', { status: 'withdrawn', vessel: 'MV Placeholder Seven' })

    const empty = { progress: null, bestQuizScore: null, completedAt: null, certificateNumber: null, certificateExpiresAt: null }
    const report = await reports().report({ actorId: owner }, companyId, NO_REPORT_FILTERS)
    expect(report.rows.filter((row) => row.profileId === newcomer)).toEqual([
      {
        profileId: newcomer, name: 'Placeholder November Crew', rank: 'Third Officer', vessel: 'MV Placeholder Six',
        courseId: drill.courseId, courseTitle: 'Placeholder Fire Drill', courseKind: 'staff_only', dueDate: null, status: 'not_started', ...empty,
      },
      {
        profileId: newcomer, name: 'Placeholder November Crew', rank: 'Third Officer', vessel: 'MV Placeholder Six',
        courseId: live.courseId, courseTitle: 'Placeholder Live Navigation Class', courseKind: 'staff_only', dueDate: null, status: 'not_in_class', ...empty,
      },
    ])
    expect(report.rows.filter((row) => row.profileId === inClass)).toEqual([
      expect.objectContaining({ courseId: drill.courseId, status: 'in_progress', progress: 33 }),
      expect.objectContaining({ courseId: live.courseId, status: 'not_started', progress: 0, bestQuizScore: null, certificateNumber: null }),
    ])
    expect(report.rows.filter((row) => row.profileId === noClass)).toEqual([
      expect.objectContaining({ courseId: drill.courseId, status: 'not_started', ...empty }),
      expect.objectContaining({ courseId: live.courseId, status: 'not_in_class', ...empty }),
    ])
    expect(report.rows.filter((row) => row.profileId === stopped).map((row) => row.status)).toEqual(['not_sharing', 'not_sharing'])
    // Each staff-only course once per staff member.
    expect(new Set(report.rows.map((row) => `${row.profileId}:${row.courseId}`)).size).toBe(8)
    expect(report.counts).toEqual({ total: 8, not_started: 3, not_in_class: 2, in_progress: 1, completed: 0, not_sharing: 2 })
    expect(report.options.courses.map((course) => course.title)).toEqual(['Placeholder Fire Drill', 'Placeholder Live Navigation Class'])

    // Both statuses filter, and the counts leave the status filter out.
    const waiting = await reports().report({ actorId: owner }, companyId, { ...NO_REPORT_FILTERS, status: 'not_in_class' })
    expect(waiting).toMatchObject({ matching: 2, counts: { total: 8, not_in_class: 2 } })
    expect(waiting.rows.map((row) => [row.profileId, row.courseId])).toEqual([[newcomer, live.courseId], [noClass, live.courseId]])
    const notStarted = await reports().report({ actorId: owner }, companyId, { ...NO_REPORT_FILTERS, status: 'not_started', courseId: drill.courseId })
    expect(notStarted).toMatchObject({ matching: 2, counts: { total: 4, not_started: 2, in_progress: 1, not_sharing: 1, not_in_class: 0 } })
    expect(notStarted.rows.map((row) => row.profileId)).toEqual([newcomer, noClass])
    const vesselSix = await reports().report({ actorId: owner }, companyId, { ...NO_REPORT_FILTERS, vessel: 'MV Placeholder Six' })
    expect(vesselSix.counts).toEqual({ total: 4, not_started: 2, not_in_class: 1, in_progress: 1, completed: 0, not_sharing: 0 })

    // The CSV: the same 11 columns, empty progress, score and certificate cells for these rows.
    const csv = await reports().exportCsv({ actorId: owner }, companyId, { ...NO_REPORT_FILTERS, vessel: 'MV Placeholder Six' })
    expect(csv.trim().split('\r\n')).toEqual([
      REPORT_CSV_HEADER.join(','),
      'Placeholder November Crew,Third Officer,MV Placeholder Six,Placeholder Fire Drill,,Not started,,,,,',
      'Placeholder November Crew,Third Officer,MV Placeholder Six,Placeholder Live Navigation Class,,Not in a class yet,,,,,',
      'Placeholder Oscar Crew,,MV Placeholder Six,Placeholder Fire Drill,,In progress,33,,,,',
      'Placeholder Oscar Crew,,MV Placeholder Six,Placeholder Live Navigation Class,,Not started,0,,,,',
    ])
    const waitingCsv = await reports().exportCsv({ actorId: owner }, companyId, { ...NO_REPORT_FILTERS, status: 'not_in_class' })
    expect(waitingCsv.trim().split('\r\n').slice(1)).toEqual([
      'Placeholder November Crew,Third Officer,MV Placeholder Six,Placeholder Live Navigation Class,,Not in a class yet,,,,,',
      'Placeholder Papa Crew,,MV Placeholder Seven,Placeholder Live Navigation Class,,Not in a class yet,,,,,',
    ])
  }, 180_000)

  it('keeps the v1 rule for seat courses: sharing crew show progress, completion and certificate, quiz scores only on v2', async () => {
    const { companyId, owner } = await organization()
    const mentor = await fixtures.createActiveMentor(db.query)
    const course = await fixtures.createPublishedCourse(db.query, mentor, { priceMinor: 100_000 })
    await db.query(`update public.learning_courses set title = 'Placeholder Seat Course' where id = $1`, [course.courseId])
    await db.query(
      `insert into public.learning_course_plans (course_id, name, price_minor, currency, access_months, position) values ($1, 'Year', 100000, 'INR', 12, 0)`,
      [course.courseId],
    )
    const { order } = await coursePaymentRepository.prepareSeatCheckoutOrder({
      profileId: owner, companyId, courseId: course.courseId, provider: 'cashfree', quantity: 5,
      billing: { stateCode: '27', company: 'Placeholder Marine Org LLP', gstin: '27AASFB2030K1ZE' },
    })
    await db.transaction((query) => coursePaymentRepository.confirmPaidOrder({ query: async (text: string, values?: readonly unknown[]) => ({ rows: await query(text, values) }) } as never, {
      orderId: order.id, providerPaymentId: `pay_${order.id.slice(0, 8)}`, amountMinor: order.amountMinor, currency: order.currency,
    }))
    const v1Sharing = await staff(companyId, 'Placeholder Golf Crew', { consentVersion: 'company-training-v1', vessel: 'MV Placeholder Three' })
    const stopped = await staff(companyId, 'Placeholder Hotel Crew', { vessel: 'MV Placeholder Three' })
    const leaving = await staff(companyId, 'Placeholder India Crew')
    const v1Completed = await staff(companyId, 'Placeholder Juliet Crew', { consentVersion: 'company-training-v1', vessel: 'MV Placeholder Three' })
    const v2Sharing = await staff(companyId, 'Placeholder Kappa Crew', { vessel: 'MV Placeholder Three' })
    const outcomes = await seatRepository.assign({ actorId: owner }, companyId, { courseId: course.courseId, profileIds: [v1Sharing, stopped, leaving, v1Completed, v2Sharing] })
    expect(outcomes.every((outcome) => outcome.ok)).toBe(true)
    const enrollmentOf = async (learnerId: string) => {
      const [row] = await db.query(`select id from public.learning_enrollments where course_id = $1 and learner_id = $2`, [course.courseId, learnerId])
      return String(row!.id)
    }
    const enrollment = { id: await enrollmentOf(v1Sharing) }
    await fixtures.completeLessons(db.query, enrollment.id, [course.lessons.intro!, course.lessons.video!, course.lessons.checklist!])
    await quizAttempts(course, enrollment.id, v1Sharing, [70, 50])
    const v1CompletedEnrollment = await enrollmentOf(v1Completed)
    await quizAttempts(course, v1CompletedEnrollment, v1Completed, [80])
    await complete(course, v1CompletedEnrollment, v1Completed, { number: 'SNS-2026-ABC000000001', expiresAt: '2028-11-20T06:00:00Z' })
    const v2Enrollment = await enrollmentOf(v2Sharing)
    await fixtures.completeLessons(db.query, v2Enrollment, [course.lessons.intro!, course.lessons.video!, course.lessons.checklist!])
    await quizAttempts(course, v2Enrollment, v2Sharing, [60, 85])
    await db.query(`update public.company_training_learners set status = 'withdrawn', withdrawn_at = now() where company_id = $1 and profile_id = $2`, [companyId, stopped])
    await db.query(`update public.company_training_learners set status = 'removed', removed_at = now() where company_id = $1 and profile_id = $2`, [companyId, leaving])

    const report = await reports().report({ actorId: owner }, companyId, NO_REPORT_FILTERS)
    // v1 never covered quiz scores (owner review, 2 Jan 2027): v1 rows keep progress, completion and certificate only.
    expect(report.rows).toEqual([
      expect.objectContaining({ profileId: v1Sharing, courseKind: 'seat', courseTitle: 'Placeholder Seat Course', status: 'in_progress', progress: 50, bestQuizScore: null }),
      expect.objectContaining({ profileId: stopped, courseKind: 'seat', status: 'not_sharing', progress: null, bestQuizScore: null }),
      expect.objectContaining({
        profileId: v1Completed, courseKind: 'seat', status: 'completed', progress: 100, bestQuizScore: null,
        completedAt: '2026-11-20T06:00:00.000Z', certificateNumber: 'SNS-2026-ABC000000001', certificateExpiresAt: '2028-11-20T06:00:00.000Z',
      }),
      expect.objectContaining({ profileId: v2Sharing, courseKind: 'seat', status: 'in_progress', progress: 50, bestQuizScore: 85 }),
    ])

    const csv = await reports().exportCsv({ actorId: owner }, companyId, NO_REPORT_FILTERS)
    expect(csv.trim().split('\r\n').slice(1)).toEqual([
      'Placeholder Golf Crew,,MV Placeholder Three,Placeholder Seat Course,,In progress,50,,,,',
      'Placeholder Hotel Crew,,MV Placeholder Three,Placeholder Seat Course,,Not sharing,,,,,',
      'Placeholder Juliet Crew,,MV Placeholder Three,Placeholder Seat Course,,Completed,100,,2026-11-20,SNS-2026-ABC000000001,2028-11-20',
      'Placeholder Kappa Crew,,MV Placeholder Three,Placeholder Seat Course,,In progress,50,85,,,',
    ])
  }, 180_000)

  it('refuses another organization’s manager, an ordinary member and the platform team', async () => {
    const { companyId } = await organization()
    const other = await organization()
    const member = await fixtures.createProfile(db.query, 'Placeholder Ordinary Member')
    await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'recruiter', now())`, [companyId, member])
    const administrator = await fixtures.createAdministrator(db.query)

    for (const actor of [{ actorId: other.owner }, { actorId: member }, { actorId: administrator, platformAdmin: true }]) {
      await expect(reports().report(actor, companyId, NO_REPORT_FILTERS)).rejects.toMatchObject({ code: 'company_training_not_allowed' })
      await expect(reports().exportCsv(actor, companyId, NO_REPORT_FILTERS)).rejects.toMatchObject({ code: 'company_training_not_allowed' })
    }
    const audits = await db.query(`select count(*)::int as count from public.audit_events where action = 'company_training.private_report_exported' and target_id = $1`, [companyId])
    expect(audits).toEqual([{ count: 0 }])
  }, 180_000)

  it('exports the filtered rows as CSV and audits the row count only, in the same transaction', async () => {
    const { companyId, owner } = await organization()
    const course = await staffOnlyCourse(companyId, owner, 'Placeholder Safety Drill')
    const sharing = await staff(companyId, '=Placeholder Kilo Crew', { vessel: 'MV Placeholder Four', rank: 'Master' })
    await staff(companyId, 'Placeholder Lima Crew', { status: 'withdrawn', vessel: 'MV Placeholder Four' })
    await staff(companyId, 'Placeholder Mike Crew', { vessel: 'MV Placeholder Five' })
    const enrollment = await enrol(course.courseId, sharing)
    await quizAttempts(course, enrollment, sharing, [60])

    const csv = await reports().exportCsv({ actorId: owner }, companyId, NO_REPORT_FILTERS)
    const lines = csv.trim().split('\r\n')
    expect(lines[0]).toBe(REPORT_CSV_HEADER.join(','))
    expect(lines.slice(1)).toEqual([
      `'=Placeholder Kilo Crew,Master,MV Placeholder Four,Placeholder Safety Drill,,Not started,0,60,,,`,
      'Placeholder Lima Crew,,MV Placeholder Four,Placeholder Safety Drill,,Not sharing,,,,,',
      'Placeholder Mike Crew,,MV Placeholder Five,Placeholder Safety Drill,,Not started,,,,,',
    ])
    const filtered = await reports().exportCsv({ actorId: owner }, companyId, { ...NO_REPORT_FILTERS, vessel: 'MV Placeholder Four', status: 'not_sharing' })
    expect(filtered.trim().split('\r\n')).toHaveLength(2)

    const audits = await db.query(
      `select actor_id, target_type, metadata from public.audit_events where action = 'company_training.private_report_exported' and target_id = $1 order by created_at, id`,
      [companyId],
    )
    expect(audits).toEqual([
      { actor_id: owner, target_type: 'company', metadata: { rows: 3 } },
      { actor_id: owner, target_type: 'company', metadata: { rows: 1 } },
    ])

    // A failed audit write rolls the whole export back: nothing is returned without its audit row.
    const failing = createTrainingReportRepository({
      query: db.query,
      transaction: (work) => db.transaction(async (query) => work(async (text, values) => {
        if (text.includes('private_report_exported')) throw new Error('audit write failed')
        return query(text, values)
      })),
    })
    await expect(failing.exportCsv({ actorId: owner }, companyId, NO_REPORT_FILTERS)).rejects.toThrow('audit write failed')
  }, 180_000)
})
