import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Free promo codes before migration 0132 (owner, 28 Dec): the app can be deployed before 0132 runs. Until it does, a
 * 100% code keeps today's behaviour (₹1 / $1 through the gateway) and nothing errors; once 0132 is applied the app
 * notices on its next check, without a restart.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { coursePaymentRepository, CoursePurchaseError } = await import('./course-payment-repository')
const { freePromoRedemptionsSupported, resetFreePromoSchemaCache } = await import('./promo-code-repository')
const fixtures = await import('./learning-test-fixtures')

const MIGRATION = '0132_promo_free_codes.sql'

beforeAll(async () => {
  db = await createTestDatabase({ skipMigrations: [MIGRATION] })
  resetFreePromoSchemaCache()
}, 120_000)

afterAll(async () => {
  await db?.close()
})

function refusal(promise: Promise<unknown>) {
  return promise.then(() => 'ok', (error: unknown) => (error instanceof CoursePurchaseError ? error.code : String(error)))
}

describe('before 0132', () => {
  it('keeps a 100% code at ₹1 through the gateway, offers no free enrolment, and errors nowhere; then notices 0132', async () => {
    const mentor = await fixtures.createActiveMentor(db.query)
    const course = await fixtures.createPublishedCourse(db.query, mentor, { priceMinor: 50_000 })
    await db.query(`insert into public.learning_promo_codes (mentor_id, course_id, code, discount_type, percent_off) values ($1, $2, 'EARLY100', 'percent', 100)`, [mentor.mentorId, course.courseId])
    const learner = await fixtures.createProfile(db.query, 'Fixture Early Learner')

    await expect(coursePaymentRepository.previewCheckout({ profileId: learner, courseId: course.courseId, promoCode: 'EARLY100' }))
      .resolves.toMatchObject({ free: false, amountMinor: 100, promo: { discountMinor: 49_900 } })
    expect(await refusal(coursePaymentRepository.enrolWithFreeCode({ profileId: learner, courseId: course.courseId, promoCode: 'EARLY100' }))).toBe('promo_not_free')
    const { order } = await coursePaymentRepository.prepareCheckoutOrder({
      profileId: learner, courseId: course.courseId, provider: 'cashfree', currencies: ['INR'], billing: { stateCode: '27' }, promoCode: 'EARLY100',
    })
    expect(order).toMatchObject({ amountMinor: 100, promoDiscountMinor: 49_900, promoCode: 'EARLY100' })
    expect(await db.query(`select status from public.learning_promo_redemptions where order_id = $1`, [order.id])).toEqual([{ status: 'reserved' }])
    expect(await db.query(`select count(*)::int as count from public.learning_enrollments where learner_id = $1`, [learner])).toEqual([{ count: 0 }])

    // 0132 runs while the app is up: the cached "no" is asked again after a few minutes, then the code is free.
    const statements = readFileSync(join(process.cwd(), 'infra/aws/database/migrations', MIGRATION), 'utf8')
      .split('-- statement-breakpoint').filter((statement) => statement.trim())
    // Halfway (the new column exists, order_id still may not be empty): still no free uses, so nothing can fail.
    await db.query(statements[0]!)
    expect(await freePromoRedemptionsSupported(db.client, Date.now() + 6 * 60_000)).toBe(false)
    await expect(coursePaymentRepository.previewCheckout({ profileId: learner, courseId: course.courseId, promoCode: 'EARLY100' }))
      .resolves.toMatchObject({ free: false, amountMinor: 100 })
    for (const statement of statements.slice(1)) await db.query(statement)
    expect(await freePromoRedemptionsSupported(db.client, Date.now() + 6 * 60_000)).toBe(false)
    expect(await freePromoRedemptionsSupported(db.client, Date.now() + 12 * 60_000)).toBe(true)
    const result = await coursePaymentRepository.enrolWithFreeCode({ profileId: learner, courseId: course.courseId, promoCode: 'EARLY100' })
    expect(result.cancelledCheckout).toBeNull()
    expect(await db.query(`select status, failure_reason from public.course_payment_orders where id = $1`, [order.id])).toEqual([{ status: 'cancelled', failure_reason: 'superseded_free_code' }])
    expect(await db.query(`select order_id, status from public.learning_promo_redemptions where profile_id = $1 order by created_at`, [learner]))
      .toEqual([{ order_id: order.id, status: 'released' }, { order_id: null, status: 'redeemed' }])
  }, 120_000)
})
