import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Free promo codes (owner, 28 Dec; migration 0132) against the real schema (PGlite), through the real checkout code:
 * a code covering the whole price enrols the member free (no order, invoice or earning) and counts one use; the
 * code's dates and limits hold; a double press gives one enrolment and one use; an unfinished checkout is cancelled
 * and a payment that still arrives for it is refunded; removed access cannot come back with a free code; wrong codes
 * are limited per member; a trainer can edit a code's total uses and end date.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { coursePaymentRepository, CoursePurchaseError, FREE_CODE_SUPERSEDED_REASON } = await import('./course-payment-repository')
const { createPromoCodeRepository, PromoLimitsError, resetFreePromoSchemaCache } = await import('./promo-code-repository')
const { PROMO_WRONG_ATTEMPTS } = await import('./promo-code-attempts')
const fixtures = await import('./learning-test-fixtures')
const { createAccountDeletionRepository } = await import('@/features/account-deletion/repository')

beforeAll(async () => {
  db = await createTestDatabase()
  resetFreePromoSchemaCache()
}, 120_000)

afterAll(async () => {
  await db?.close()
})

type Course = Awaited<ReturnType<typeof fixtures.createPublishedCourse>>

async function member(label: string) {
  return fixtures.createProfile(db.query, label)
}

async function code(mentorId: string, values: Record<string, unknown>) {
  const record = { mentor_id: mentorId, discount_type: 'percent', percent_off: 100, ...values }
  const columns = Object.keys(record)
  const rows = await db.query(
    `insert into public.learning_promo_codes (${columns.join(', ')}) values (${columns.map((_, index) => `$${index + 1}`).join(', ')}) returning id`,
    Object.values(record),
  )
  return rows[0]!.id as string
}

async function paidCourse(priceMinor = 50_000) {
  const mentor = await fixtures.createActiveMentor(db.query)
  const course = await fixtures.createPublishedCourse(db.query, mentor, { priceMinor })
  return { mentor, course }
}

function enrolFree(profileId: string, course: Course, promoCode: string, options: { planId?: string | null; now?: Date } = {}) {
  return coursePaymentRepository.enrolWithFreeCode({ profileId, courseId: course.courseId, promoCode, ...options })
}

function checkout(profileId: string, course: Course, options: { promoCode?: string; planId?: string | null; now?: Date } = {}) {
  return coursePaymentRepository.prepareCheckoutOrder({ profileId, courseId: course.courseId, provider: 'cashfree', currencies: ['INR', 'USD'], billing: { stateCode: '27', country: 'US' }, ...options })
}

function pgClient(query: (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>) {
  return {
    async query<T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) {
      return { rows: await query(text, values) as T[] }
    },
  }
}

function pay(orderId: string, amountMinor: number, now = new Date()) {
  return db.transaction((query) => coursePaymentRepository.confirmPaidOrder(
    pgClient(query),
    { orderId, providerPaymentId: `pay_${orderId.slice(0, 8)}`, amountMinor, currency: 'INR', now },
  ))
}

function refusal(promise: Promise<unknown>) {
  return promise.then(() => 'ok', (error: unknown) => (error instanceof CoursePurchaseError || error instanceof PromoLimitsError ? error.code : String(error)))
}

async function enrolment(profileId: string, course: Course) {
  const rows = await db.query(
    `select id, enrollment_source, status, payment_order_id, plan_id, access_expires_at from public.learning_enrollments where learner_id = $1 and course_id = $2`,
    [profileId, course.courseId],
  )
  return rows[0] ?? null
}

async function uses(codeId: string) {
  const [row] = await db.query(
    `select used_count,
            (select count(*)::int from public.learning_promo_redemptions where code_id = $1 and status = 'redeemed') as redeemed
     from public.learning_promo_codes where id = $1`,
    [codeId],
  )
  return { usedCount: Number(row!.used_count), redeemed: Number(row!.redeemed) }
}

describe('a code that covers the whole price enrols the member free (0132)', () => {
  it('enrols with no order, invoice or earning, counts one use, and records it against the enrolment', async () => {
    const { mentor, course } = await paidCourse(50_000)
    const codeId = await code(mentor.mentorId, { course_id: course.courseId, code: 'GIFT100' })
    const learner = await member('Fixture Free Learner A')

    // Apply shows it as free, without reserving anything.
    await expect(coursePaymentRepository.previewCheckout({ profileId: learner, courseId: course.courseId, promoCode: 'gift100' }))
      .resolves.toMatchObject({ free: true, amountMinor: 0, promo: { code: 'GIFT100', discountMinor: 50_000 } })
    // A paid checkout with it is refused: a free code is never charged, not even ₹1.
    expect(await refusal(checkout(learner, course, { promoCode: 'GIFT100' }))).toBe('promo_free_enrolment')

    const result = await enrolFree(learner, course, ' gift100 ')
    expect(result.cancelledCheckout).toBeNull()
    expect(await enrolment(learner, course)).toMatchObject({ id: result.enrollmentId, enrollment_source: 'free', status: 'active', payment_order_id: null, access_expires_at: null })
    expect(await db.query(`select order_id, enrollment_id, status, discount_minor::int, currency from public.learning_promo_redemptions where code_id = $1`, [codeId]))
      .toEqual([{ order_id: null, enrollment_id: result.enrollmentId, status: 'redeemed', discount_minor: 50_000, currency: 'INR' }])
    expect(await uses(codeId)).toEqual({ usedCount: 1, redeemed: 1 })
    expect(await db.query(`select count(*)::int as count from public.course_payment_orders where profile_id = $1`, [learner])).toEqual([{ count: 0 }])
    expect(await db.query(`select count(*)::int as count from public.seller_earnings where seller_profile_id = $1`, [mentor.userId])).toEqual([{ count: 0 }])
    expect(await db.query(`select action, amount_minor::int, actor_profile_id from public.payment_audit_events where subject_type = 'learning_promo_redemption' and subject_id = $1`, [result.redemptionId]))
      .toEqual([{ action: 'free_code_enrolled', amount_minor: 0, actor_profile_id: learner }])
    // The normal enrolment notice.
    expect(await db.query(`select count(*)::int as count from public.notifications where recipient_id = $1 and course_id = $2`, [learner, course.courseId])).toEqual([{ count: 1 }])
    expect(await db.query(`select count(*)::int as count from public.tax_invoices invoice join public.course_payment_orders o on o.id = invoice.order_id where o.profile_id = $1`, [learner])).toEqual([{ count: 0 }])
  }, 120_000)

  it('makes the sale price free, and a fixed amount at or above it; a maximum discount that leaves something to pay is not free', async () => {
    const { mentor, course } = await paidCourse(80_000)
    await db.query(`update public.learning_courses set discount_price_minor = 60000 where id = $1`, [course.courseId])
    await code(mentor.mentorId, { course_id: course.courseId, code: 'FIXED600', discount_type: 'fixed', percent_off: null, amount_off_minor: 60_000, currency: 'INR' })
    await code(mentor.mentorId, { course_id: course.courseId, code: 'CAPPED', max_discount_minor: 10_000, currency: 'INR' })
    const a = await member('Fixture Free Learner B1')
    const b = await member('Fixture Free Learner B2')

    await expect(enrolFree(a, course, 'FIXED600')).resolves.toMatchObject({ courseId: course.courseId })
    expect(await db.query(`select discount_minor::int from public.learning_promo_redemptions redemption join public.learning_promo_codes code on code.id = redemption.code_id where code.code = 'FIXED600'`)).toEqual([{ discount_minor: 60_000 }])
    // 100% capped at ₹100: ₹500 is left to pay, so this is an ordinary paid checkout with the code.
    expect(await refusal(enrolFree(b, course, 'CAPPED'))).toBe('promo_not_free')
    await expect(checkout(b, course, { promoCode: 'CAPPED' })).resolves.toMatchObject({ order: { amountMinor: 50_000, promoDiscountMinor: 10_000 } })
    expect(await enrolment(b, course)).toBeNull()
  }, 120_000)

  it('keeps the dates, the total limit and the per-member limit', async () => {
    const { mentor, course } = await paidCourse()
    const other = await fixtures.createPublishedCourse(db.query, mentor, { priceMinor: 50_000 })
    await code(mentor.mentorId, { course_id: course.courseId, code: 'ENDED100', valid_until: new Date(Date.now() - 60_000).toISOString() })
    await code(mentor.mentorId, { course_id: course.courseId, code: 'LATER100', valid_from: new Date(Date.now() + 86_400_000).toISOString() })
    const onceId = await code(mentor.mentorId, { course_id: course.courseId, code: 'ONE100', usage_limit: 1 })
    await code(mentor.mentorId, { code: 'EACH100', per_member_limit: 1 })
    const a = await member('Fixture Free Learner C1')
    const b = await member('Fixture Free Learner C2')

    expect(await refusal(enrolFree(a, course, 'ENDED100'))).toBe('promo_expired')
    expect(await refusal(enrolFree(a, course, 'LATER100'))).toBe('promo_not_started')
    await enrolFree(a, course, 'ONE100')
    expect(await refusal(enrolFree(b, course, 'ONE100'))).toBe('promo_exhausted')
    expect(await uses(onceId)).toEqual({ usedCount: 1, redeemed: 1 })
    // All of the trainer's courses, once per member: a second course with the same code is refused.
    await enrolFree(b, course, 'EACH100')
    expect(await refusal(enrolFree(b, other, 'EACH100'))).toBe('promo_member_limit')
    expect(await enrolment(b, other)).toBeNull()
  }, 120_000)

  it('gives one enrolment and one use when the button is pressed twice at once', async () => {
    const { mentor, course } = await paidCourse()
    const codeId = await code(mentor.mentorId, { course_id: course.courseId, code: 'TWICE100' })
    const learner = await member('Fixture Free Learner D')

    const results = await Promise.allSettled([enrolFree(learner, course, 'TWICE100'), enrolFree(learner, course, 'TWICE100')])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const lost = results.find((result) => result.status === 'rejected') as PromiseRejectedResult
    expect((lost.reason as InstanceType<typeof CoursePurchaseError>).code).toBe('already_enrolled')
    expect(await db.query(`select count(*)::int as count from public.learning_enrollments where learner_id = $1 and course_id = $2`, [learner, course.courseId])).toEqual([{ count: 1 }])
    expect(await uses(codeId)).toEqual({ usedCount: 1, redeemed: 1 })
    // A third press later still changes nothing.
    expect(await refusal(enrolFree(learner, course, 'TWICE100'))).toBe('already_enrolled')
    expect(await uses(codeId)).toEqual({ usedCount: 1, redeemed: 1 })
  }, 120_000)

  it('gives a time-limited plan its access period, does not extend running access on a second press, and renews ended access', async () => {
    const { mentor, course } = await paidCourse(90_000)
    const plan = await db.query(
      `insert into public.learning_course_plans (course_id, name, price_minor, currency, access_months, position) values ($1, 'Self-paced', 30000, 'INR', 6, 0) returning id`,
      [course.courseId],
    )
    const planId = plan[0]!.id as string
    const codeId = await code(mentor.mentorId, { course_id: course.courseId, code: 'SIX100', per_member_limit: 2 })
    const learner = await member('Fixture Free Learner E')
    const at = new Date('2030-03-31T08:00:00.000Z')

    await enrolFree(learner, course, 'SIX100', { planId, now: at })
    const first = await enrolment(learner, course)
    expect(first).toMatchObject({ enrollment_source: 'free', plan_id: planId })
    expect(new Date(first!.access_expires_at as string).toISOString()).toBe('2030-09-30T08:00:00.000Z')

    // Access still running: a second press is "already enrolled", with no extension and no second use.
    expect(await refusal(enrolFree(learner, course, 'SIX100', { planId, now: new Date('2030-04-01T08:00:00.000Z') }))).toBe('already_enrolled')
    expect(await uses(codeId)).toEqual({ usedCount: 1, redeemed: 1 })

    // Ended access may be renewed with a free code (within the per-member limit), from the renewal.
    const later = new Date('2031-01-10T08:00:00.000Z')
    await enrolFree(learner, course, 'SIX100', { planId, now: later })
    const renewed = await enrolment(learner, course)
    expect(renewed!.id).toBe(first!.id)
    expect(new Date(renewed!.access_expires_at as string).toISOString()).toBe('2031-07-10T08:00:00.000Z')
    expect(await uses(codeId)).toEqual({ usedCount: 2, redeemed: 2 })
    // The per-member limit (2) now stops a third renewal.
    expect(await refusal(enrolFree(learner, course, 'SIX100', { planId, now: new Date('2031-08-01T08:00:00.000Z') }))).toBe('promo_member_limit')
  }, 120_000)

  it('refuses a member whose access was removed, a refunded purchase included', async () => {
    const { mentor, course } = await paidCourse()
    await code(mentor.mentorId, { course_id: course.courseId, code: 'BACK100' })
    const removed = await member('Fixture Free Learner F1')
    const refunded = await member('Fixture Free Learner F2')
    await db.query(`insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, revoked_at) values ($1, $2, 'trainer', 'revoked', now())`, [course.courseId, removed])
    await db.query(`insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, revoked_at) values ($1, $2, 'purchase', 'revoked', now())`, [course.courseId, refunded])

    expect(await refusal(enrolFree(removed, course, 'BACK100'))).toBe('enrollment_revoked')
    expect(await refusal(enrolFree(refunded, course, 'BACK100'))).toBe('enrollment_revoked')
    expect(await refusal(coursePaymentRepository.previewCheckout({ profileId: removed, courseId: course.courseId, promoCode: 'BACK100' }))).toBe('enrollment_revoked')
    expect(await enrolment(removed, course)).toMatchObject({ status: 'revoked' })
    expect(await db.query(`select count(*)::int as count from public.learning_promo_redemptions redemption join public.learning_promo_codes code on code.id = redemption.code_id where code.code = 'BACK100'`)).toEqual([{ count: 0 }])
  }, 120_000)
})

describe('an unfinished checkout, then a free code', () => {
  it('cancels the checkout and gives its reserved use back; a payment that still arrives is refunded and changes nothing', async () => {
    const { mentor, course } = await paidCourse(50_000)
    const codeId = await code(mentor.mentorId, { course_id: course.courseId, code: 'SWAP100', per_member_limit: 1 })
    await code(mentor.mentorId, { course_id: course.courseId, code: 'TEN', percent_off: 10 })
    const learner = await member('Fixture Free Learner G')

    // The member starts paying with another code and leaves the checkout open at the gateway.
    const started = await checkout(learner, course, { promoCode: 'TEN' })
    await coursePaymentRepository.attachProviderOrder(started.order.id, `crs_${started.order.id.replaceAll('-', '')}`, 'session_fixture')

    const result = await enrolFree(learner, course, 'SWAP100')
    expect(result.cancelledCheckout).toEqual({ orderId: started.order.id, provider: 'cashfree', providerOrderId: `crs_${started.order.id.replaceAll('-', '')}` })
    expect(await db.query(`select status, failure_reason from public.course_payment_orders where id = $1`, [started.order.id])).toEqual([{ status: 'cancelled', failure_reason: FREE_CODE_SUPERSEDED_REASON }])
    expect(await db.query(`select status from public.learning_promo_redemptions where order_id = $1`, [started.order.id])).toEqual([{ status: 'released' }])
    const before = await enrolment(learner, course)

    // The payment arrives anyway (webhook or return page): it is never kept.
    const outcome = await pay(started.order.id, started.order.amountMinor)
    expect(outcome).toMatchObject({ state: 'refund_due', reason: 'free_code_enrolled' })
    expect(await db.query(`select status, enrollment_confirmed_at, refund_due_reason from public.course_payment_orders where id = $1`, [started.order.id]))
      .toEqual([{ status: 'paid', enrollment_confirmed_at: null, refund_due_reason: 'free_code_enrolled' }])
    expect(await enrolment(learner, course)).toEqual(before)
    expect(await db.query(`select status from public.learning_promo_redemptions where order_id = $1`, [started.order.id])).toEqual([{ status: 'released' }])
    expect(await uses(codeId)).toEqual({ usedCount: 1, redeemed: 1 })
    expect(await db.query(`select count(*)::int as count from public.seller_earnings where source_id = $1`, [started.order.id])).toEqual([{ count: 0 }])
    // A repeated confirmation keeps the same answer.
    await expect(pay(started.order.id, started.order.amountMinor)).resolves.toMatchObject({ state: 'refund_due', reason: 'free_code_enrolled' })
  }, 120_000)

  it('frees the per-member use the open checkout had reserved for the same code before counting', async () => {
    const { mentor, course } = await paidCourse(50_000)
    // Before 0132 ran, the member opened a ₹1 checkout with the 100% code (its use reserved); now it is free.
    const codeId = await code(mentor.mentorId, { course_id: course.courseId, code: 'SAME100', per_member_limit: 1 })
    const learner = await member('Fixture Free Learner H')
    const order = await db.query(
      `insert into public.course_payment_orders (course_id, profile_id, course_title, list_price_minor, amount_minor, currency, provider, promo_code_id, promo_code, promo_discount_minor, created_at)
       values ($1, $2, 'Fixture', 50000, 100, 'INR', 'cashfree', $3, 'SAME100', 49900, now() - interval '5 minutes') returning id`,
      [course.courseId, learner, codeId],
    )
    await db.query(
      `insert into public.learning_promo_redemptions (code_id, order_id, profile_id, course_id, discount_minor, currency, status, reserved_until)
       values ($1, $2, $3, $4, 49900, 'INR', 'reserved', now() + interval '1 hour')`,
      [codeId, order[0]!.id, learner, course.courseId],
    )
    const result = await enrolFree(learner, course, 'SAME100')
    expect(result.cancelledCheckout).toBeNull()
    expect(await uses(codeId)).toEqual({ usedCount: 1, redeemed: 1 })
  }, 120_000)
})

describe('wrong code attempts per member', () => {
  it(`allows ${PROMO_WRONG_ATTEMPTS.max} wrong codes an hour, then refuses every code; right codes do not count; other members are not affected`, async () => {
    const { mentor, course } = await paidCourse(50_000)
    await code(mentor.mentorId, { course_id: course.courseId, code: 'RIGHT10', percent_off: 10 })
    await code(mentor.mentorId, { course_id: course.courseId, code: 'RIGHT100' })
    const guesser = await member('Fixture Guesser')
    const neighbour = await member('Fixture Neighbour')
    const preview = (profileId: string, promoCode: string) => coursePaymentRepository.previewCheckout({ profileId, courseId: course.courseId, promoCode })

    // Right codes (and requests with no code) are not counted.
    for (let index = 0; index < PROMO_WRONG_ATTEMPTS.max + 2; index += 1) await expect(preview(guesser, 'RIGHT10')).resolves.toMatchObject({ amountMinor: 45_000 })
    for (let index = 0; index < PROMO_WRONG_ATTEMPTS.max; index += 1) {
      expect(await refusal(index % 2 ? enrolFree(guesser, course, `GUESS${index}`) : preview(guesser, `GUESS${index}`))).toBe('promo_not_found')
    }
    // The next try is refused before the code is looked at, even the right one, on every path.
    expect(await refusal(preview(guesser, 'RIGHT10'))).toBe('promo_attempts_exceeded')
    expect(await refusal(enrolFree(guesser, course, 'RIGHT100'))).toBe('promo_attempts_exceeded')
    expect(await refusal(checkout(guesser, course, { promoCode: 'RIGHT10' }))).toBe('promo_attempts_exceeded')
    expect(await enrolment(guesser, course)).toBeNull()
    // Buying without a code still works; another member is not affected.
    await expect(checkout(guesser, course)).resolves.toMatchObject({ order: { amountMinor: 50_000 } })
    await expect(preview(neighbour, 'RIGHT10')).resolves.toMatchObject({ amountMinor: 45_000 })
    // Only the member's id and the course are stored, never the typed code.
    const stored = await db.query(`select details::text as details from public.payment_audit_events where subject_type = 'learning_promo_attempt' and subject_id = $1`, [guesser])
    expect(stored.length).toBeGreaterThan(0)
    expect(stored.some((row) => /GUESS|RIGHT/.test(String(row.details)))).toBe(false)

    // An hour later the window has moved on.
    await db.query(`update public.payment_audit_events set created_at = created_at - interval '61 minutes' where subject_type = 'learning_promo_attempt' and subject_id = $1`, [guesser])
    await expect(preview(guesser, 'RIGHT10')).resolves.toMatchObject({ amountMinor: 45_000 })
  }, 120_000)

  it('counts tries made at the same moment, so a burst cannot pass the limit', async () => {
    const { course } = await paidCourse(50_000)
    const guesser = await member('Fixture Burst Guesser')
    const results = await Promise.all(Array.from({ length: PROMO_WRONG_ATTEMPTS.max + 4 }, (_, index) => refusal(enrolFree(guesser, course, `BURST${index}`))))
    expect(results.filter((result) => result === 'promo_not_found').length).toBeLessThanOrEqual(PROMO_WRONG_ATTEMPTS.max)
    expect(results.filter((result) => result === 'promo_attempts_exceeded').length).toBeGreaterThanOrEqual(4)
  }, 120_000)
})

describe('editing a code’s total uses and end date', () => {
  it('lets only the owner edit, keeps total uses at or above the uses taken, clears limits, and ends a code now', async () => {
    const { mentor, course } = await paidCourse(50_000)
    const repository = createPromoCodeRepository({ query: db.query, transaction: db.transaction })
    const codeId = await code(mentor.mentorId, { course_id: course.courseId, code: 'EDIT100', usage_limit: 10 })
    await enrolFree(await member('Fixture Edit Learner A'), course, 'EDIT100')
    await enrolFree(await member('Fixture Edit Learner B'), course, 'EDIT100')
    const stranger = await member('Fixture Stranger')

    await expect(repository.updateLimits(stranger, { codeId, usageLimit: 50, validUntil: null })).rejects.toThrow('promo_code_not_found')
    expect(await refusal(repository.updateLimits(mentor.userId, { codeId, usageLimit: 1, validUntil: null }))).toBe('promo_limit_below_used')
    await expect(repository.updateLimits(mentor.userId, { codeId, usageLimit: 2, validUntil: '2099-12-31T18:29:59.000Z' })).resolves.toMatchObject({ used: 2 })
    expect(await db.query(`select usage_limit, valid_until from public.learning_promo_codes where id = $1`, [codeId])).toEqual([{ usage_limit: 2, valid_until: new Date('2099-12-31T18:29:59.000Z') }])
    expect(await refusal(enrolFree(await member('Fixture Edit Learner C'), course, 'EDIT100'))).toBe('promo_exhausted')

    // Cleared: no limit and no end date.
    await repository.updateLimits(mentor.userId, { codeId, usageLimit: null, validUntil: null })
    expect(await db.query(`select usage_limit, valid_until from public.learning_promo_codes where id = $1`, [codeId])).toEqual([{ usage_limit: null, valid_until: null }])
    await enrolFree(await member('Fixture Edit Learner D'), course, 'EDIT100')

    // Ended now: new checkouts are refused at once.
    const now = new Date(Date.now() - 1000)
    await repository.updateLimits(mentor.userId, { codeId, usageLimit: null, validUntil: null, endNow: true }, now)
    expect(await db.query(`select valid_until from public.learning_promo_codes where id = $1`, [codeId])).toEqual([{ valid_until: now }])
    expect(await refusal(enrolFree(await member('Fixture Edit Learner E'), course, 'EDIT100'))).toBe('promo_expired')

    // The end date stays after the start date.
    const scheduled = await code(mentor.mentorId, { course_id: course.courseId, code: 'SOON100', valid_from: '2099-01-01T00:00:00.000Z' })
    expect(await refusal(repository.updateLimits(mentor.userId, { codeId: scheduled, usageLimit: null, validUntil: '2098-12-31T00:00:00.000Z' }))).toBe('promo_end_before_start')
  }, 120_000)
})

describe('a free use outlives its enrolment (owner, 28 Dec: account deletion and cleanup must work)', () => {
  async function freeUse(redemptionId: string) {
    const [row] = await db.query(`select order_id, enrollment_id, is_free, status from public.learning_promo_redemptions where id = $1`, [redemptionId])
    return row ?? null
  }

  it('lets the enrolment be deleted; the use stays free, redeemed and counted, so the limits still hold', async () => {
    const { mentor, course } = await paidCourse()
    const codeId = await code(mentor.mentorId, { course_id: course.courseId, code: 'GONE100', usage_limit: 1, per_member_limit: 1 })
    const learner = await member('Fixture Gone Learner')
    const result = await enrolFree(learner, course, 'GONE100')
    expect(await uses(codeId)).toEqual({ usedCount: 1, redeemed: 1 })

    await db.query(`delete from public.learning_enrollments where learner_id = $1`, [learner])

    expect(await enrolment(learner, course)).toBeNull()
    expect(await freeUse(result.redemptionId)).toEqual({ order_id: null, enrollment_id: null, is_free: true, status: 'redeemed' })
    expect(await uses(codeId)).toEqual({ usedCount: 1, redeemed: 1 })
    // Still counted: the same member and anyone else are refused by the limits.
    expect(await refusal(enrolFree(learner, course, 'GONE100'))).toBe('promo_exhausted')
    expect(await refusal(enrolFree(await member('Fixture Gone Other'), course, 'GONE100'))).toBe('promo_exhausted')
  }, 120_000)

  it('deletes the account of a member who used a free code, and the code keeps its use', async () => {
    const { mentor, course } = await paidCourse()
    const codeId = await code(mentor.mentorId, { course_id: course.courseId, code: 'BYE100', usage_limit: 5 })
    const learner = await member('Fixture Leaving Learner')
    const result = await enrolFree(learner, course, 'BYE100')
    expect(await uses(codeId)).toEqual({ usedCount: 1, redeemed: 1 })

    await createAccountDeletionRepository({ transaction: db.transaction, query: db.query }).deleteAccountWithIdentity(learner, async () => {})

    expect(await enrolment(learner, course)).toBeNull()
    expect(await freeUse(result.redemptionId)).toMatchObject({ order_id: null, enrollment_id: null, is_free: true, status: 'redeemed' })
    expect(await uses(codeId)).toEqual({ usedCount: 1, redeemed: 1 })
  }, 120_000)

  it('keeps every use tied to an order unless it is free, and a free use has no order', async () => {
    const { mentor, course } = await paidCourse()
    const codeId = await code(mentor.mentorId, { course_id: course.courseId, code: 'RULE100' })
    const learner = await member('Fixture Rule Learner')
    const insert = (orderId: string | null, isFree: boolean) => db.query(
      `insert into public.learning_promo_redemptions (code_id, order_id, is_free, profile_id, course_id, discount_minor, currency, status, reserved_until)
       values ($1, $2, $3, $4, $5, 100, 'INR', 'redeemed', now())`,
      [codeId, orderId, isFree, learner, course.courseId],
    )
    await expect(insert(null, false)).rejects.toThrow(/learning_promo_redemptions_subject_check/)
    const { order } = await checkout(learner, course)
    await expect(insert(order.id, true)).rejects.toThrow(/learning_promo_redemptions_subject_check/)
  }, 120_000)
})
