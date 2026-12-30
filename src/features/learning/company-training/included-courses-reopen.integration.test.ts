import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Private training, our own courses given free from a plan (owner, 30 Dec 2026, final rule), against the real schema
 * (PGlite) and the real checkout, payment, refund, tax and company seat code: a person whose earlier access ended
 * because they were refunded, or because their company paid seat moved to someone else, can be given the course. It
 * opens only through the free seat; nothing from the old purchase comes back; no payment or tax record changes; and
 * the company never sees the refund. Placeholder data only.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { coursePaymentRepository } = await import('../course-payment-repository')
const { createEnrollmentRepository } = await import('../enrollment-repository')
const { createLearnerCourseRepository } = await import('../learner-course-repository')
const { createLearnerProgressRepository } = await import('../learner-progress-repository')
const { createIncludedCoursesRepository } = await import('./included-courses-repository')
const { createTrainingReportRepository } = await import('./report-repository')
const { NO_REPORT_FILTERS, trainingReportCsv } = await import('./report-rules')
const { seatRepository } = await import('./seat-repository')
const { PRIVATE_TRAINING_CONSENT_VERSION } = await import('./private-training-rules')
const fixtures = await import('../learning-test-fixtures')

beforeAll(async () => {
  db = await createTestDatabase()
}, 180_000)

afterAll(async () => {
  await db?.close()
})

let sequence = 0
const included = () => createIncludedCoursesRepository({ query: db.query, transaction: db.transaction })
const learner = () => createLearnerCourseRepository({ query: db.query })
const enrollments = () => createEnrollmentRepository({ query: db.query, transaction: db.transaction })
const progress = () => createLearnerProgressRepository({ transaction: db.transaction })
const report = () => createTrainingReportRepository({ query: db.query, transaction: db.transaction })

function pgClient(query: (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>) {
  return {
    async query<T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) {
      return { rows: await query(text, values) as T[] }
    },
  }
}

async function organization() {
  sequence += 1
  const owner = await fixtures.createProfile(db.query, 'Placeholder Org Owner')
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ($1, 'Placeholder Marine Org', $2, true) returning id`,
    [`placeholder-reopen-${sequence}`, owner],
  )
  const companyId = String(company!.id)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'owner', now())`, [companyId, owner])
  return { companyId, owner }
}

async function privateTraining(companyId: string, options: { enabled?: boolean } = {}) {
  await db.query(
    `insert into public.company_private_training (company_id, enabled, ends_at, staff_limit, video_hours_limit, includes_platform_courses)
     values ($1, $2, now() + interval '365 days', 100, 25, true)
     on conflict (company_id) do update set enabled = excluded.enabled`,
    [companyId, options.enabled ?? true],
  )
}

async function staff(companyId: string, label = 'Placeholder Crew Member') {
  const profileId = await fixtures.createProfile(db.query, label)
  await db.query(
    `insert into public.company_training_learners (company_id, profile_id, status, consent_version, consented_at) values ($1, $2, 'active', $3, now())`,
    [companyId, profileId, PRIVATE_TRAINING_CONSENT_VERSION],
  )
  return profileId
}

/** A paid course sold by a trainer, later moved to our own organization (a fixture shortcut: the sale stays as made). */
async function paidCourse() {
  const mentor = await fixtures.createActiveMentor(db.query)
  return fixtures.createPublishedCourse(db.query, mentor, { priceMinor: 250_000 })
}

async function makeOurs(courseId: string, ours: { companyId: string; owner: string }) {
  await db.query(`update public.learning_courses set company_id = $2, mentor_id = null, created_by_user_id = $3 where id = $1`, [courseId, ours.companyId, ours.owner])
}

async function setup() {
  const admin = await fixtures.createAdministrator(db.query)
  const ours = await organization()
  await included().setPlatformCoursesCompany(admin, ours.companyId)
  const customer = await organization()
  await privateTraining(customer.companyId)
  return { admin, ours, customer, manager: { actorId: customer.owner } }
}

/** A real purchase (order, GST invoice, seller earning) and a real refund (credit note, earning reversal). */
async function buyAndRefund(profileId: string, courseId: string) {
  const { order } = await coursePaymentRepository.prepareCheckoutOrder({ profileId, courseId, provider: 'cashfree', currencies: ['INR'], billing: { stateCode: '27' } })
  await db.transaction((query) => coursePaymentRepository.confirmPaidOrder(pgClient(query), {
    orderId: order.id, providerPaymentId: `pay_${order.id.slice(0, 8)}`, amountMinor: order.amountMinor, currency: order.currency,
  }))
  await db.transaction((query) => coursePaymentRepository.markOrderRefunded(pgClient(query), order.id, { refundStatus: 'processed', reason: 'admin_refund' }))
  return order.id
}

/** Every payment and tax record there is, whole tables, in a stable order. */
const PAYMENT_TABLES = [
  'course_payment_orders', 'tax_invoices', 'tax_credit_notes', 'tax_document_emails', 'tax_document_sequences', 'seller_earnings',
  'payment_audit_events', 'payout_items', 'payouts', 'learning_promo_redemptions', 'company_training_seats', 'company_training_seat_refunds',
]

async function paymentSnapshot() {
  const snapshot: Record<string, QueryResultRow[]> = {}
  for (const table of PAYMENT_TABLES) {
    snapshot[table] = await db.query(`select to_jsonb(t) as row from public.${table} t order by to_jsonb(t)::text`)
  }
  return snapshot
}

async function usable(profileId: string, slug: string) {
  const loaded = await learner().getLearnerCourse(profileId, slug)
  return loaded !== null && loaded.accessExpired !== true
}

async function canRecord(profileId: string, slug: string, lessonId: string) {
  try {
    await progress().completeLesson(profileId, slug, lessonId)
    return true
  } catch (error) {
    if (error instanceof Error && error.message === 'lesson_not_accessible') return false
    throw error
  }
}

describe('a refunded buyer can be given the course from the plan', () => {
  it('opens it only through the free seat, changes no payment or tax record, and closes it with nothing of the purchase back when the plan ends', async () => {
    const { ours, customer, manager } = await setup()
    const course = await paidCourse()
    const person = await staff(customer.companyId)
    const orderId = await buyAndRefund(person, course.courseId)
    await makeOurs(course.courseId, ours)
    const [refunded] = await db.query(`select * from public.learning_enrollments where course_id = $1 and learner_id = $2`, [course.courseId, person])
    expect(refunded).toMatchObject({ status: 'revoked', enrollment_source: 'purchase', payment_order_id: orderId })
    expect(await db.query(`select count(*)::int as count from public.tax_credit_notes note join public.tax_invoices invoice on invoice.id = note.invoice_id where invoice.order_id = $1`, [orderId])).toEqual([{ count: 1 }])
    const before = await paymentSnapshot()

    const [outcome] = await included().assign(manager, customer.companyId, { courseId: course.courseId, profileIds: [person] })
    expect(outcome).toMatchObject({ ok: true, alreadyHad: false, enrollmentId: refunded!.id })
    const [reopened] = await db.query(`select * from public.learning_enrollments where id = $1`, [refunded!.id])
    expect(reopened).toMatchObject({
      status: 'active', enrollment_source: 'trainer', payment_order_id: null, plan_id: null, access_expires_at: null,
      company_seat_id: null, company_included_seat_id: expect.any(String),
    })
    const [seat] = await db.query(`select id, enrollment_id from public.company_training_included_seats where learner_id = $1`, [person])
    expect(seat).toEqual({ id: reopened!.company_included_seat_id, enrollment_id: refunded!.id })

    expect(await usable(person, course.slug)).toBe(true)
    expect(await canRecord(person, course.slug, course.lessons.intro!)).toBe(true)
    // Not their own purchase again: no end date, not "bought", and they can buy it (for when the seat ends).
    expect(await enrollments().getLearnerEnrollment(person, course.courseId)).toMatchObject({ enrollmentSource: 'trainer', accessExpiresAt: null })
    const quote = await coursePaymentRepository.previewCheckout({ profileId: person, courseId: course.courseId })
    expect(quote).toMatchObject({ amountMinor: expect.any(Number) })

    // The plan ends: access closes, and nothing from the old purchase comes back.
    await privateTraining(customer.companyId, { enabled: false })
    expect(await usable(person, course.slug)).toBe(false)
    expect(await canRecord(person, course.slug, course.lessons.checklist!)).toBe(false)
    expect(await enrollments().getLearnerEnrollment(person, course.courseId)).toBeNull()
    const [after] = await db.query(`select status, enrollment_source, payment_order_id, access_expires_at from public.learning_enrollments where id = $1`, [refunded!.id])
    expect(after).toEqual({ status: 'active', enrollment_source: 'trainer', payment_order_id: null, access_expires_at: null })
    // Buying it again works as for any refunded buyer.
    expect(await coursePaymentRepository.previewCheckout({ profileId: person, courseId: course.courseId })).toMatchObject({ amountMinor: expect.any(Number) })

    expect(await paymentSnapshot()).toEqual(before)
  }, 180_000)

  it('keeps the course for someone refunded after the company gave it (the refund comes after the seat)', async () => {
    const { ours, customer, manager } = await setup()
    const course = await paidCourse()
    const person = await staff(customer.companyId)
    const { order } = await coursePaymentRepository.prepareCheckoutOrder({ profileId: person, courseId: course.courseId, provider: 'cashfree', currencies: ['INR'], billing: { stateCode: '27' } })
    await db.transaction((query) => coursePaymentRepository.confirmPaidOrder(pgClient(query), {
      orderId: order.id, providerPaymentId: `pay_${order.id.slice(0, 8)}`, amountMinor: order.amountMinor, currency: order.currency,
    }))
    await makeOurs(course.courseId, ours)
    const [outcome] = await included().assign(manager, customer.companyId, { courseId: course.courseId, profileIds: [person] })
    expect(outcome).toMatchObject({ ok: true, alreadyHad: true, enrollmentId: null })

    await db.transaction((query) => coursePaymentRepository.markOrderRefunded(pgClient(query), order.id, { refundStatus: 'processed', reason: 'admin_refund' }))
    expect(await db.query(`select status from public.course_payment_orders where id = $1`, [order.id])).toEqual([{ status: 'refunded' }])
    expect(await db.query(`select status, payment_order_id, company_included_seat_id is not null as on_seat from public.learning_enrollments where course_id = $1 and learner_id = $2`, [course.courseId, person]))
      .toEqual([{ status: 'active', payment_order_id: null, on_seat: true }])
    expect(await usable(person, course.slug)).toBe(true)
    await privateTraining(customer.companyId, { enabled: false })
    expect(await usable(person, course.slug)).toBe(false)
  }, 180_000)
})

describe('a person whose company paid seat moved to someone else can be given the course from the plan', () => {
  it('re-opens their enrolment under the free seat; the paid seat and its order stay as they are', async () => {
    const { ours, customer, manager } = await setup()
    const course = await paidCourse()
    const first = await staff(customer.companyId, 'Placeholder Crew First')
    const second = await staff(customer.companyId, 'Placeholder Crew Second')
    const { order } = await coursePaymentRepository.prepareSeatCheckoutOrder({
      profileId: customer.owner, companyId: customer.companyId, courseId: course.courseId, provider: 'cashfree', quantity: 2,
      billing: { stateCode: '27', company: 'Placeholder Shipping LLP', gstin: '27AASFB2030K1ZE' },
    })
    await db.transaction((query) => coursePaymentRepository.confirmPaidOrder(pgClient(query), {
      orderId: order.id, providerPaymentId: `pay_${order.id.slice(0, 8)}`, amountMinor: order.amountMinor, currency: order.currency,
    }))
    const [assigned] = await seatRepository.assign(manager, customer.companyId, { courseId: course.courseId, profileIds: [first] })
    if (!assigned?.ok) throw new Error('assign failed')
    await seatRepository.reassign(manager, customer.companyId, { seatId: assigned.seatId, toProfileId: second })
    expect(await db.query(`select status from public.learning_enrollments where id = $1`, [assigned.enrollmentId])).toEqual([{ status: 'revoked' }])
    await makeOurs(course.courseId, ours)
    const before = await paymentSnapshot()

    const [outcome] = await included().assign(manager, customer.companyId, { courseId: course.courseId, profileIds: [first] })
    expect(outcome).toMatchObject({ ok: true, enrollmentId: assigned.enrollmentId })
    expect(await usable(first, course.slug)).toBe(true)
    expect(await db.query(`select learner_id from public.company_training_seats where id = $1`, [assigned.seatId])).toEqual([{ learner_id: second }])
    expect(await paymentSnapshot()).toEqual(before)

    const [seat] = await db.query(`select id from public.company_training_included_seats where learner_id = $1 and status = 'assigned'`, [first])
    await included().unassign(manager, customer.companyId, String(seat!.id))
    expect(await usable(first, course.slug)).toBe(false)
  }, 180_000)
})

describe('the company never sees a refund', () => {
  it('shows a refunded buyer only from the day the course was given, with no refund, order or price anywhere in the report or CSV', async () => {
    const { ours, customer, manager } = await setup()
    const course = await paidCourse()
    const person = await staff(customer.companyId)
    await buyAndRefund(person, course.courseId)
    // Progress and a certificate from before the refund.
    const [own] = await db.query(`select id from public.learning_enrollments where course_id = $1 and learner_id = $2`, [course.courseId, person])
    await db.query(
      `insert into public.learning_progress (enrollment_id, lesson_id, completed, completed_at, viewed_at) values ($1, $2, true, now() - interval '20 days', now() - interval '20 days')`,
      [own!.id, course.lessons.intro],
    )
    await makeOurs(course.courseId, ours)
    await included().assign(manager, customer.companyId, { courseId: course.courseId, profileIds: [person] })

    const rows = (await report().report(manager, customer.companyId, NO_REPORT_FILTERS)).rows
    const row = rows.find((item) => item.profileId === person)
    expect(row).toMatchObject({ courseKind: 'included', status: 'not_started', progress: 0, completedAt: null, certificateNumber: null })
    const csv = trainingReportCsv(rows)
    const text = JSON.stringify(rows) + csv
    for (const word of [/refund/i, /order/i, /₹/, /2,500|2500|250000/, /purchase/i, /bought/i]) expect(text).not.toMatch(word)

    await progress().completeLesson(person, course.slug, course.lessons.checklist!)
    const later = (await report().report(manager, customer.companyId, NO_REPORT_FILTERS)).rows.find((item) => item.profileId === person)
    expect(later!.status).toBe('in_progress')
    expect(later!.progress).toBeGreaterThan(0)
  }, 180_000)
})
