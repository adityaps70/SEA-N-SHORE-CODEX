import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Owner (31 Dec): "cancel the new mandate and keep the old one", against the real schema (PGlite, every migration): the
 * store queries the ledger uses to decide (a successful payment of the earlier mandate since the new setup started, the
 * open mandate that replaced one, a one-time audit marker) and the billing page query that brings back a set-aside
 * setup for its notice. No migration is needed.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { createSqlBillingStore, insertCheckout, mapPlanPrice } = await import('./subscription-store')
const { createSubscriptionRepository } = await import('./subscription-repository')

type Tx = { query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<{ rows: T[] }> }
const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
  db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) as never[] }) }))
const store = (tx: Tx) => createSqlBillingStore(tx as never)

let member = ''
let monthly: ReturnType<typeof mapPlanPrice>

beforeAll(async () => {
  db = await createTestDatabase()
  const [row] = await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder Member') returning id`)
  member = String(row!.id)
  const [price] = await db.query(`select * from public.plan_prices where plan_code = 'creator_pro' and billing_interval = 'month' and active limit 1`)
  monthly = mapPlanPrice(price!)
}, 120_000)

afterAll(async () => {
  await db?.close()
})

async function checkout(input: { status: string; replaces?: string | null; activated: boolean; createdAt: string }) {
  const id = crypto.randomUUID()
  await inTx((tx) => insertCheckout(tx as never, {
    id, subject: { kind: 'profile', profileId: member }, createdBy: member, price: monthly, environment: 'sandbox',
    providerSubscriptionId: `snss_${id.replace(/-/g, '')}`, startsAt: null, replacesCheckoutId: input.replaces ?? null,
  }))
  await db.query(
    `update public.subscription_checkouts set status = $2::text, activated_at = $3::timestamptz, created_at = $4::timestamptz where id = $1::uuid`,
    [id, input.status, input.activated ? input.createdAt : null, input.createdAt],
  )
  return id
}

async function payment(checkoutId: string, status: string, paidAt: string | null, createdAt: string) {
  await db.query(
    `insert into public.subscription_payments (checkout_id, profile_id, provider, provider_payment_id, payment_type, amount_minor, currency, status, raw_status, paid_at, created_at)
     select c.id, c.profile_id, 'cashfree', $2::text, 'CHARGE', 10000, 'INR', $3::text, upper($3::text), $4::timestamptz, $5::timestamptz
     from public.subscription_checkouts c where c.id = $1::uuid`,
    [checkoutId, `p_${crypto.randomUUID().slice(0, 8)}`, status, paidAt, createdAt],
  )
}

describe('keeping the earlier mandate (owner 31 Dec): store queries on the real schema', () => {
  it('finds a successful payment of the earlier mandate taken since the new setup started, never a pending or older one', async () => {
    const earlier = await checkout({ status: 'on_hold', activated: true, createdAt: '2026-09-01T06:00:00.000Z' })
    const since = new Date('2026-10-01T06:00:00.000Z')
    await payment(earlier, 'success', '2026-09-01T06:00:00.000Z', '2026-09-01T06:00:00.000Z')
    await payment(earlier, 'pending', null, '2026-10-01T07:00:00.000Z')
    await expect(inTx((tx) => store(tx).successfulChargeSince(earlier, since))).resolves.toBeNull()
    await payment(earlier, 'success', '2026-10-01T09:00:00.000Z', '2026-09-30T06:00:00.000Z')
    await expect(inTx((tx) => store(tx).successfulChargeSince(earlier, since))).resolves.toMatchObject({ status: 'success', paidAt: '2026-10-01T09:00:00.000Z' })
  })

  it('finds the open mandate that replaced one, and a one-time audit marker', async () => {
    const earlier = await checkout({ status: 'replaced', activated: true, createdAt: '2026-09-01T06:00:00.000Z' })
    await expect(inTx((tx) => store(tx).findOpenReplacement(earlier))).resolves.toBeNull()
    await checkout({ status: 'failed', replaces: earlier, activated: false, createdAt: '2026-10-01T05:00:00.000Z' })
    const replacement = await checkout({ status: 'active', replaces: earlier, activated: true, createdAt: '2026-10-01T06:00:00.000Z' })
    await expect(inTx((tx) => store(tx).findOpenReplacement(earlier))).resolves.toMatchObject({ id: replacement })

    await expect(inTx((tx) => store(tx).hasCheckoutAudit(replacement, 'earlier_payment_not_kept'))).resolves.toBe(false)
    await inTx((tx) => store(tx).audit({ actorType: 'system', subjectType: 'subscription_checkout', subjectId: replacement, action: 'earlier_payment_not_kept', details: { reason: 'payment_pending' } }))
    await expect(inTx((tx) => store(tx).hasCheckoutAudit(replacement, 'earlier_payment_not_kept'))).resolves.toBe(true)
    await expect(inTx((tx) => store(tx).hasCheckoutAudit(earlier, 'earlier_payment_not_kept'))).resolves.toBe(false)
  })

  it('the billing page brings back a setup set aside for its notice, and not one replaced the usual way', async () => {
    const now = new Date()
    const recent = new Date(now.getTime() - 3_600_000).toISOString()
    const kept = await checkout({ status: 'active', activated: true, createdAt: new Date(now.getTime() - 40 * 86_400_000).toISOString() })
    const setAside = await checkout({ status: 'replaced', replaces: kept, activated: false, createdAt: recent })
    const repository = createSubscriptionRepository({ query: (text, values) => db.query(text, values) })
    await expect(repository.getSubjectBilling({ kind: 'profile', profileId: member }, now)).resolves.toMatchObject({ pendingCheckout: { id: setAside, status: 'replaced', activatedAt: null } })
    await db.query(`update public.subscription_checkouts set activated_at = now() where id = $1::uuid`, [setAside])
    const after = await repository.getSubjectBilling({ kind: 'profile', profileId: member }, now)
    expect(after.pendingCheckout?.id).not.toBe(setAside)
  })
})
