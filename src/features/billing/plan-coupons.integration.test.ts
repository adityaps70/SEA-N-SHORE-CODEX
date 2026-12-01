import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Plan coupons, Part A (owner, 30 Nov), against the real schema (PGlite, every migration): migration 0114's tables and
 * checks, the SQL use counting (a use counts while the member or bank is approving, and for good once approved), the
 * "new subscribers only" check, one coupon per subscription, and the admin list and uses log.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { createSqlCouponGate, createPlanCouponRepository, PlanCouponExistsError } = await import('./plan-coupon-repository')
const { insertCheckout, mapPlanPrice } = await import('./subscription-store')
const { planCouponInputSchema } = await import('./plan-coupons')

type Tx = { query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<{ rows: T[] }> }
const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
  db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) as never[] }) }))

let alice = ''
let bob = ''
let admin = ''
let monthly: ReturnType<typeof mapPlanPrice>

beforeAll(async () => {
  db = await createTestDatabase()
  const rows = await db.query(
    `insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder Member A'), (gen_random_uuid(), 'Placeholder Member B'), (gen_random_uuid(), 'Placeholder Admin') returning id`,
  )
  ;[alice, bob, admin] = rows.map((row) => String(row.id))
  const [price] = await db.query(`select * from public.plan_prices where plan_code = 'creator_pro' and billing_interval = 'month' and active limit 1`)
  monthly = mapPlanPrice(price!)
}, 120_000)

afterAll(async () => {
  await db?.close()
})

const repository = () => createPlanCouponRepository((text, values) => db.query(text, values))
const gate = () => createSqlCouponGate((text, values) => db.query(text, values))

async function checkoutFor(profileId: string, options: { status?: string; activated?: boolean; createdAt?: string } = {}) {
  const id = crypto.randomUUID()
  await inTx((tx) => insertCheckout(tx as never, {
    id, subject: { kind: 'profile', profileId }, createdBy: profileId, price: monthly, environment: 'sandbox',
    providerSubscriptionId: `snss_${id.replace(/-/g, '')}`, startsAt: null, replacesCheckoutId: null, couponFreeUntil: new Date('2027-01-01T00:00:00Z'),
  }))
  await db.query(
    `update public.subscription_checkouts set status = $2::text, activated_at = $3::timestamptz, created_at = coalesce($4::timestamptz, created_at) where id = $1::uuid`,
    [id, options.status ?? 'created', options.activated ? '2026-10-01T00:00:00Z' : null, options.createdAt ?? null],
  )
  return id
}

describe('plan coupons in the database (migration 0114)', () => {
  it('saves a coupon from the admin form, refuses a duplicate code, and the table refuses impossible discounts', async () => {
    const input = planCouponInputSchema.parse({
      code: 'welcome3', note: null, planCodes: ['creator_pro'], intervals: ['month', 'year'], discountKind: 'free_months', percentOff: null,
      freeMonths: 3, periods: 1, newSubscribersOnly: false, usageLimit: 2, perSubjectLimit: 1, validFrom: null, validUntil: null,
    })
    const coupon = await repository().create(input, admin)
    expect(coupon).toMatchObject({ code: 'WELCOME3', planCodes: ['creator_pro'], intervals: ['month', 'year'], freeMonths: 3, usageLimit: 2, perSubjectLimit: 1 })
    await expect(repository().create(input, admin)).rejects.toBeInstanceOf(PlanCouponExistsError)
    await expect(db.query(
      `insert into public.plan_coupons (code, plan_codes, intervals, discount_kind, percent_off, free_months) values ('BADONE', '{creator_pro}', '{month}', 'free_months', 50, 3)`,
    )).rejects.toThrow(/plan_coupons_discount_check/)
    await expect(db.query(
      `insert into public.plan_coupons (code, plan_codes, intervals, discount_kind, percent_off) values ('BADPLAN', '{basic}', '{month}', 'percent', 100)`,
    )).rejects.toThrow(/plan_coupons_plans_check/)
  })

  it('counts a use while the member is setting up (a day) and once approved, per coupon and per member', async () => {
    const coupon = (await gate().findByCode('WELCOME3'))!
    const approved = await checkoutFor(alice, { status: 'active', activated: true })
    const settingUp = await checkoutFor(bob)
    const abandoned = await checkoutFor(bob, { createdAt: '2026-01-01T00:00:00Z' })
    for (const checkoutId of [approved, settingUp, abandoned]) {
      const profileId = checkoutId === approved ? alice : bob
      await inTx((tx) => gate().insertRedemption(tx as never, {
        couponId: coupon.id, checkoutId, subject: { kind: 'profile', profileId }, code: coupon.code, coupon,
        baseAmountMinor: monthly.amountMinor, freeUntil: new Date('2027-01-01T00:00:00Z'), createdBy: profileId,
      }))
    }
    await expect(inTx((tx) => gate().usage(tx as never, coupon.id, { kind: 'profile', profileId: alice }))).resolves.toEqual({ total: 2, mine: 1 })
    await expect(inTx((tx) => gate().usage(tx as never, coupon.id, { kind: 'profile', profileId: bob }))).resolves.toEqual({ total: 2, mine: 1 })
    await expect(gate().couponIdForCheckout(approved)).resolves.toBe(coupon.id)

    // One coupon per subscription.
    await expect(inTx((tx) => gate().insertRedemption(tx as never, {
      couponId: coupon.id, checkoutId: approved, subject: { kind: 'profile', profileId: alice }, code: coupon.code, coupon,
      baseAmountMinor: monthly.amountMinor, freeUntil: new Date('2027-01-01T00:00:00Z'), createdBy: alice,
    }))).rejects.toThrow(/plan_coupon_redemptions_checkout_uq/)

    // An approved mandate makes a member a returning subscriber.
    await expect(inTx((tx) => gate().hadPaidPlan(tx as never, { kind: 'profile', profileId: alice }, 'creator_pro'))).resolves.toBe(true)
    await expect(inTx((tx) => gate().hadPaidPlan(tx as never, { kind: 'profile', profileId: bob }, 'creator_pro'))).resolves.toBe(false)
  })

  it('lists coupons with their use counts and every use for the administrator, and switches a coupon off and on', async () => {
    const [row] = await repository().list()
    expect(row).toMatchObject({ code: 'WELCOME3', uses: 2, activeUses: 1 })
    const uses = await repository().listUses()
    expect(uses).toHaveLength(3)
    expect(uses.map((use) => use.subjectName).sort()).toEqual(['Placeholder Member A', 'Placeholder Member B', 'Placeholder Member B'])
    const off = await repository().setDisabled(row!.id, true)
    expect(off?.disabledAt).not.toBeNull()
    const on = await repository().setDisabled(row!.id, false)
    expect(on?.disabledAt).toBeNull()
  })

  it('locks the coupon row while its uses are counted', async () => {
    await inTx(async (tx) => {
      const locked = await gate().lockByCode(tx as never, 'WELCOME3')
      expect(locked?.code).toBe('WELCOME3')
    })
  })
})
