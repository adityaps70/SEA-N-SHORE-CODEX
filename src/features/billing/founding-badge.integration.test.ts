import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * The Founding Member badge against the real schema (PGlite, every migration including 0118): it shows while the
 * member has lifetime access, goes when a refund ends it, can be hidden by its holder only, and reads as no badge
 * before 0118 is applied. Placeholder members only; no Cashfree calls.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const repo = await import('./founding-member-repository')
const badge = await import('./founding-badge-repository')
const { FOUNDING_MEMBER_PRICE_MINOR } = await import('./founding-member')

type Tx = { query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<{ rows: T[] }> }
const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
  db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) as never[] }) }))
const q = <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => db.query(text, values) as Promise<T[]>

const NOW = new Date('2027-01-05T06:00:00.000Z')
const ENDS_AT = '2027-02-28T18:29:59.000Z'
let members: string[] = []
let next = 0
const member = () => members[next++]!

/** A member who bought the plan: order created, paid and access granted. */
async function founder() {
  const profileId = member()
  const { order } = await inTx((tx) => repo.createLifetimeOrder(tx, { profileId, now: NOW, termsVersion: 'founding-2027-01', billing: { stateCode: '27' } }))
  await inTx((tx) => repo.markLifetimeOrderPaid(tx, { orderId: order.id, providerPaymentId: `pay_${order.id.slice(0, 8)}`, paidAmountMinor: FOUNDING_MEMBER_PRICE_MINOR, paidAt: NOW, now: NOW }))
  await inTx((tx) => repo.grantLifetimeAccess(tx, { orderId: order.id, now: NOW }))
  return { profileId, orderId: order.id }
}

beforeAll(async () => {
  db = await createTestDatabase()
  const values = Array.from({ length: 20 }, (_, index) => `(gen_random_uuid(), 'Placeholder Member ${index + 1}')`).join(', ')
  members = (await db.query(`insert into public.profiles (id, full_name) values ${values} returning id`)).map((row) => String(row.id))
}, 120_000)

afterAll(async () => {
  await db?.close()
})

beforeEach(async () => {
  badge.resetFoundingBadgeSupportForTests()
  await db.query(`delete from public.founding_member_badge_settings`)
  await db.query(`delete from public.lifetime_plan_orders`)
  await db.query(`delete from public.account_subscriptions where billing_provider = 'lifetime'`)
  await db.query(
    `insert into public.site_settings (key, value) values ('founding_member_plan', $1::jsonb)
     on conflict (key) do update set value = excluded.value`,
    [JSON.stringify({ enabled: true, seatLimit: 10, endsAt: ENDS_AT })],
  )
})

describe('who holds the badge', () => {
  it('shows from the moment the plan starts, only for founders', async () => {
    const { profileId } = await founder()
    const other = member()
    expect(await badge.listVisibleFoundingBadges([profileId, other], NOW, q)).toEqual(new Set([profileId]))
    await expect(badge.readOwnFoundingBadge(profileId, NOW, q)).resolves.toEqual({ holds: true, hidden: false })
    await expect(badge.readOwnFoundingBadge(other, NOW, q)).resolves.toEqual({ holds: false, hidden: false })
  })

  it('does not show for a paid order whose access has not started yet', async () => {
    const profileId = member()
    const { order } = await inTx((tx) => repo.createLifetimeOrder(tx, { profileId, now: NOW, termsVersion: 'founding-2027-01', billing: { stateCode: '27' } }))
    await inTx((tx) => repo.markLifetimeOrderPaid(tx, { orderId: order.id, providerPaymentId: 'pay_pending', paidAmountMinor: FOUNDING_MEMBER_PRICE_MINOR, paidAt: NOW, now: NOW }))
    expect(await badge.listVisibleFoundingBadges([profileId], NOW, q)).toEqual(new Set())
  })

  it('goes away when the payment is refunded', async () => {
    const { profileId, orderId } = await founder()
    await inTx((tx) => repo.markLifetimeOrderRefunded(tx, { orderId, providerRefundId: 'rf_test', now: NOW }))
    expect(await badge.listVisibleFoundingBadges([profileId], NOW, q)).toEqual(new Set())
    await expect(badge.readOwnFoundingBadge(profileId, NOW, q)).resolves.toEqual({ holds: false, hidden: false })
  })

  it('does not show for other plans (monthly Creator Pro)', async () => {
    const profileId = member()
    await db.query(
      `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, current_period_ends_at)
       values ($1::uuid, 'creator_pro', 'active', 'cashfree', now() + interval '30 days')`,
      [profileId],
    )
    expect(await badge.listVisibleFoundingBadges([profileId], NOW, q)).toEqual(new Set())
    await db.query(`delete from public.account_subscriptions where profile_id = $1::uuid`, [profileId])
  })

  it('ignores ids that are not member ids and answers empty for none', async () => {
    const { profileId } = await founder()
    expect(await badge.listVisibleFoundingBadges([], NOW, q)).toEqual(new Set())
    expect(await badge.listVisibleFoundingBadges(['not-a-uuid', profileId, profileId], NOW, q)).toEqual(new Set([profileId]))
  })
})

describe('hiding the badge', () => {
  it('lets the founder hide and show it again', async () => {
    const { profileId } = await founder()
    await expect(badge.setFoundingBadgeHidden(profileId, true, NOW, q)).resolves.toEqual({ holds: true, hidden: true })
    expect(await badge.listVisibleFoundingBadges([profileId], NOW, q)).toEqual(new Set())
    await expect(badge.readOwnFoundingBadge(profileId, NOW, q)).resolves.toEqual({ holds: true, hidden: true })
    await expect(badge.setFoundingBadgeHidden(profileId, false, NOW, q)).resolves.toEqual({ holds: true, hidden: false })
    expect(await badge.listVisibleFoundingBadges([profileId], NOW, q)).toEqual(new Set([profileId]))
  })

  it('refuses a member who does not hold it, and stores nothing', async () => {
    const other = member()
    await expect(badge.setFoundingBadgeHidden(other, true, NOW, q)).rejects.toBeInstanceOf(badge.FoundingBadgeNotHeldError)
    expect(await db.query(`select profile_id from public.founding_member_badge_settings`)).toHaveLength(0)
  })

  it('removes the choice with the account', async () => {
    const { profileId } = await founder()
    await badge.setFoundingBadgeHidden(profileId, true, NOW, q)
    await db.query(`delete from public.account_subscriptions where profile_id = $1::uuid`, [profileId])
    await db.query(`update public.lifetime_plan_orders set profile_id = null where profile_id = $1::uuid`, [profileId])
    await db.query(`delete from public.profiles where id = $1::uuid`, [profileId])
    expect(await db.query(`select profile_id from public.founding_member_badge_settings`)).toHaveLength(0)
  })
})

describe('when the database cannot answer', () => {
  it('reads as no badge instead of failing the page', async () => {
    const failing = (() => Promise.reject(new Error('database unavailable'))) as typeof q
    const { profileId } = await founder()
    expect(await badge.listVisibleFoundingBadges([profileId], NOW, failing)).toEqual(new Set())
    await expect(badge.readOwnFoundingBadge(profileId, NOW, failing)).resolves.toEqual({ holds: false, hidden: false })
  })
})

describe('before migration 0118', () => {
  let before: TestDatabase
  beforeAll(async () => {
    before = await createTestDatabase({ skipMigrations: ['0118_lifetime_plan.sql'] })
  }, 120_000)
  afterAll(async () => {
    await before?.close()
  })

  it('reads as no badge and refuses to store a choice', async () => {
    badge.resetFoundingBadgeSupportForTests()
    const query = ((text: string, values?: readonly unknown[]) => before.query(text, values)) as typeof q
    const [row] = await before.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder') returning id`)
    const profileId = String(row!.id)
    expect(await badge.listVisibleFoundingBadges([profileId], NOW, query)).toEqual(new Set())
    await expect(badge.readOwnFoundingBadge(profileId, NOW, query)).resolves.toEqual({ holds: false, hidden: false })
    await expect(badge.setFoundingBadgeHidden(profileId, true, NOW, query)).rejects.toBeInstanceOf(badge.FoundingBadgeNotHeldError)
    await expect(badge.foundingBadgeSupported(query)).resolves.toBe(false)
  })
})
