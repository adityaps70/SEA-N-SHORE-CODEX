import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import type { CheckoutClient, CreateCheckoutInput, PaymentGateway } from '@/features/payments/types'

/**
 * When Founding Member sales stop, checked server side by the checkout itself (owner, 1 Jan 2027): at the last date in
 * the Admin setting (entered as 11:59 PM India time) or when the 10 places are sold, whichever comes first. Its own
 * database, so the places counted are only the ones bought here. Placeholder members and a fake Cashfree.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { createFoundingMemberService } = await import('./founding-member-service')
const { FOUNDING_MEMBER_TERMS_VERSION } = await import('./founding-member-terms')
const { FoundingOfferClosedError, FOUNDING_MEMBER_PRICE_MINOR } = await import('./founding-member')
const { countSeatsTaken } = await import('./founding-member-repository')
const { SITE_SETTING_DEFAULTS } = await import('@/features/site-settings/schemas')

type Tx = { query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<{ rows: T[] }> }
const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
  db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) as never[] }) }))

const MINUTE = 60_000
let clock: Date
let members: string[] = []
let next = 0
const member = () => members[next++]!

const gateway = {
  name: 'cashfree' as const,
  requiresCustomerPhone: true,
  currencies: ['INR'] as const,
  createCheckout: vi.fn(async (input: CreateCheckoutInput) => ({
    providerOrderId: input.gatewayOrderId,
    providerSessionId: `session_${input.gatewayOrderId}`,
    client: { provider: 'cashfree', providerOrderId: input.gatewayOrderId, paymentSessionId: `session_${input.gatewayOrderId}`, mode: 'sandbox' } as CheckoutClient,
  })),
  restoreCheckout: vi.fn(() => null),
  confirmOrder: vi.fn(),
  refund: vi.fn(),
  verifyWebhook: () => true,
}

const service = () => createFoundingMemberService({
  getGateway: async () => gateway as unknown as PaymentGateway,
  hasPendingPlanSignUp: async () => false,
  stopAutoPay: vi.fn(async () => {}),
  now: () => clock,
  siteUrl: () => 'https://www.example.invalid',
  log: () => {},
})

const start = (profileId: string) => service().startCheckout({
  profileId,
  customer: { id: profileId, email: 'placeholder@example.invalid', phone: '+919999999999', name: 'Placeholder Member' },
  billing: { stateCode: '27' },
  termsVersion: FOUNDING_MEMBER_TERMS_VERSION,
})

async function pay(orderId: string) {
  const [order] = await db.query(`select provider_order_id from public.lifetime_plan_orders where id = $1`, [orderId])
  const result = await inTx((tx) => service().applyGatewayEvent(tx as never, {
    kind: 'payment_succeeded',
    provider: 'cashfree',
    providerOrderId: String(order!.provider_order_id),
    providerPaymentId: `cfpay_${orderId.slice(0, 8)}`,
    amountMinor: FOUNDING_MEMBER_PRICE_MINOR,
    currency: 'INR',
    occurredAt: clock.toISOString(),
  }))
  if (result.afterCommit) await result.afterCommit()
}

/** The Admin setting as saved: the default places (10), switched on, with this last date. */
async function saveSetting(endsAt: string) {
  await db.query(
    `insert into public.site_settings (key, value) values ('founding_member_plan', $1::jsonb)
     on conflict (key) do update set value = excluded.value`,
    [JSON.stringify({ ...SITE_SETTING_DEFAULTS.founding_member_plan, enabled: true, endsAt })],
  )
}

const ordersOf = (profileId: string) => db.query(`select status from public.lifetime_plan_orders where profile_id = $1`, [profileId])
const sold = () => inTx((tx) => countSeatsTaken(tx, clock))

beforeAll(async () => {
  db = await createTestDatabase()
  const values = Array.from({ length: 20 }, (_, index) => `(gen_random_uuid(), 'Placeholder Member ${index + 1}')`).join(', ')
  members = (await db.query(`insert into public.profiles (id, full_name) values ${values} returning id`)).map((row) => String(row.id))
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('the last date comes from the Admin setting (11:59 PM India time)', () => {
  it('31 March 2027 (the default): open at 11:58 PM, refused at 11:59 PM (the time saved) and at 12:00 AM on 1 April', async () => {
    await db.query(`delete from public.lifetime_plan_orders`)
    expect(SITE_SETTING_DEFAULTS.founding_member_plan.endsAt).toBe('2027-03-31T18:29:00.000Z')
    await saveSetting(SITE_SETTING_DEFAULTS.founding_member_plan.endsAt!)

    clock = new Date('2027-03-31T23:58:00+05:30')
    const before = member()
    await expect(start(before)).resolves.toMatchObject({ amountMinor: FOUNDING_MEMBER_PRICE_MINOR })

    for (const at of ['2027-03-31T23:59:00+05:30', '2027-04-01T00:00:00+05:30']) {
      clock = new Date(at)
      const late = member()
      await expect(start(late)).rejects.toMatchObject({ name: 'FoundingOfferClosedError', reason: 'ended' })
      expect(await ordersOf(late)).toEqual([])
    }
    expect(await sold()).toBe(1)
  })

  it('follows the setting when Admin changes the date: one minute before is open, one minute after is refused', async () => {
    await db.query(`delete from public.lifetime_plan_orders`)
    const endsAt = '2027-02-28T18:29:00.000Z'
    await saveSetting(endsAt)
    const end = new Date(endsAt).getTime()

    clock = new Date(end - MINUTE)
    await expect(start(member())).resolves.toMatchObject({ amountMinor: FOUNDING_MEMBER_PRICE_MINOR })
    clock = new Date(end + MINUTE)
    const late = member()
    await expect(start(late)).rejects.toMatchObject({ name: 'FoundingOfferClosedError', reason: 'ended' })
    expect(await ordersOf(late)).toEqual([])
  })
})

describe('10 places', () => {
  it('sells exactly 10 and refuses the 11th member before the last date', async () => {
    await db.query(`delete from public.lifetime_plan_orders`)
    await db.query(`delete from public.account_subscriptions where billing_provider = 'lifetime'`)
    const endsAt = SITE_SETTING_DEFAULTS.founding_member_plan.endsAt!
    await saveSetting(endsAt)
    expect(SITE_SETTING_DEFAULTS.founding_member_plan.seatLimit).toBe(10)
    clock = new Date('2027-01-05T06:00:00.000Z')

    for (let bought = 0; bought < 10; bought += 1) {
      const { orderId } = await start(member())
      await pay(orderId)
    }
    expect(await sold()).toBe(10)
    expect(await db.query(`select 1 from public.lifetime_plan_orders where status = 'paid'`)).toHaveLength(10)

    const eleventh = member()
    const refusal = await start(eleventh).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(FoundingOfferClosedError)
    expect(refusal).toMatchObject({ reason: 'sold_out' })
    expect(await ordersOf(eleventh)).toEqual([])
    expect(new Date(endsAt).getTime()).toBeGreaterThan(clock.getTime())
  })
})
