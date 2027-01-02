import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Founding Member, Lifetime against the real schema (PGlite, every migration including 0118): the switch (off by
 * default: no order, the offer reads closed), the places and the races around the last one, the end date, holds
 * running out, payments that must be returned, refunded places going back, and lifetime access with no end date.
 * Placeholder members only; no Cashfree calls.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const repo = await import('./founding-member-repository')
const { FoundingOfferClosedError, FOUNDING_MEMBER_PRICE_MINOR } = await import('./founding-member')
const { createSqlBillingStore } = await import('./subscription-store')

type Tx = { query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<{ rows: T[] }> }
const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
  db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) as never[] }) }))

const NOW = new Date('2027-01-05T06:00:00.000Z')
const ENDS_AT = '2027-02-28T18:29:59.000Z'
const minutes = (count: number, from = NOW) => new Date(from.getTime() + count * 60_000)
const BILLING = { stateCode: '27' }
const TERMS = 'founding-2027-01'

let members: string[] = []
let next = 0
const member = () => members[next++]!

async function setSettings(value: unknown) {
  await db.query(
    `insert into public.site_settings (key, value) values ('founding_member_plan', $1::jsonb)
     on conflict (key) do update set value = excluded.value`,
    [JSON.stringify(value)],
  )
}

const create = (profileId: string, now = NOW, billing: Record<string, unknown> = BILLING) =>
  inTx((tx) => repo.createLifetimeOrder(tx, { profileId, now, termsVersion: TERMS, billing }))
const offer = (profileId: string | null, now = NOW) => inTx((tx) => repo.readFoundingOffer(tx, { profileId, now }))
const seats = (now = NOW) => inTx((tx) => repo.countSeatsTaken(tx, now))
const pay = (orderId: string, options: { now?: Date; amount?: number; paymentId?: string } = {}) =>
  inTx((tx) => repo.markLifetimeOrderPaid(tx, {
    orderId,
    providerPaymentId: options.paymentId ?? `pay_${orderId.slice(0, 8)}`,
    paidAmountMinor: options.amount ?? FOUNDING_MEMBER_PRICE_MINOR,
    paidAt: options.now ?? NOW,
    now: options.now ?? NOW,
  }))
const refund = (orderId: string, now = NOW) => inTx((tx) => repo.markLifetimeOrderRefunded(tx, { orderId, providerRefundId: `rf_${orderId.slice(0, 8)}`, now }))
const grant = (orderId: string, now = NOW) => inTx((tx) => repo.grantLifetimeAccess(tx, { orderId, now }))

async function closedReason(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    if (error instanceof FoundingOfferClosedError) return error.reason
    throw error
  }
  return 'created'
}

beforeAll(async () => {
  db = await createTestDatabase()
  const values = Array.from({ length: 60 }, (_, index) => `(gen_random_uuid(), 'Placeholder Member ${index + 1}')`).join(', ')
  members = (await db.query(`insert into public.profiles (id, full_name) values ${values} returning id`)).map((row) => String(row.id))
}, 120_000)

afterAll(async () => {
  await db?.close()
})

beforeEach(async () => {
  // Each test starts from no orders and no lifetime access, with the setting row removed (the default: off).
  await db.query(`delete from public.lifetime_plan_orders`)
  await db.query(`delete from public.account_subscriptions where billing_provider in ('lifetime', 'cashfree')`)
  await db.query(`delete from public.site_settings where key = 'founding_member_plan'`)
})

describe('switch off (the default)', () => {
  it('creates no order and reads closed while the setting has never been saved', async () => {
    const profileId = member()
    await expect(offer(profileId)).resolves.toEqual({ open: false, reason: 'switched_off' })
    await expect(offer(null)).resolves.toEqual({ open: false, reason: 'switched_off' })
    await expect(closedReason(create(profileId))).resolves.toBe('switched_off')
    await expect(repo.createFoundingMemberRepository().offer(profileId, NOW)).resolves.toEqual({ open: false, reason: 'switched_off' })
    await expect(repo.loadFoundingSettings((text, values) => db.query(text, values))).resolves.toEqual({ enabled: false, seatLimit: 10, endsAt: '2027-03-31T18:29:00.000Z' })
    expect(await db.query(`select id from public.lifetime_plan_orders`)).toHaveLength(0)
    expect(await db.query(`select id from public.payment_audit_events where subject_type = 'lifetime_plan_order'`)).toHaveLength(0)
  })

  it('creates no order while switched off with every other condition met, and refuses before reading the billing details', async () => {
    await setSettings({ enabled: false, seatLimit: 50, endsAt: ENDS_AT })
    const profileId = member()
    await expect(offer(profileId)).resolves.toEqual({ open: false, reason: 'switched_off' })
    await expect(closedReason(create(profileId))).resolves.toBe('switched_off')
    // Even with billing details that would be refused: the switch is checked first.
    await expect(closedReason(create(profileId, NOW, {}))).resolves.toBe('switched_off')
    await expect(closedReason(repo.createFoundingMemberRepository().createOrder({ profileId, now: NOW, termsVersion: TERMS, billing: BILLING }))).resolves.toBe('switched_off')
    expect(await db.query(`select id from public.lifetime_plan_orders`)).toHaveLength(0)
  })

  it('reads off when the stored value cannot be trusted (switched on without an end date)', async () => {
    await setSettings({ enabled: true, seatLimit: 50, endsAt: null })
    await expect(closedReason(create(member()))).resolves.toBe('switched_off')
    expect(await db.query(`select id from public.lifetime_plan_orders`)).toHaveLength(0)
  })

  it('stops new orders the moment it is switched off; an open order can still be paid and is honoured', async () => {
    await setSettings({ enabled: true, seatLimit: 50, endsAt: ENDS_AT })
    const buyer = member()
    const { order } = await create(buyer)
    await setSettings({ enabled: false, seatLimit: 50, endsAt: ENDS_AT })
    await expect(closedReason(create(member()))).resolves.toBe('switched_off')
    await expect(closedReason(create(buyer))).resolves.toBe('switched_off')
    await expect(pay(order.id, { now: minutes(5) })).resolves.toMatchObject({ kind: 'honoured' })
  })

  it('cannot grant lifetime access without a paid order', async () => {
    const { rows } = await inTx((tx) => tx.query(`select gen_random_uuid() as id`))
    await expect(grant(String(rows[0]!.id))).rejects.toBeInstanceOf(repo.LifetimeOrderNotFoundError)
    expect(await db.query(`select id from public.account_subscriptions where billing_provider = 'lifetime'`)).toHaveLength(0)
  })
})

describe('creating an order', () => {
  beforeEach(() => setSettings({ enabled: true, seatLimit: 50, endsAt: ENDS_AT }))

  it('creates a pln_ order for Rs 50,000 with its GST split, holds a place for 30 minutes, and audits it', async () => {
    const profileId = member()
    await expect(offer(profileId)).resolves.toEqual({ open: true, seatLimit: 50, seatsTaken: 0, seatsLeft: 50, endsAt: ENDS_AT })
    const { order, reused } = await create(profileId, NOW, { stateCode: '29' })
    expect(reused).toBe(false)
    expect(order).toMatchObject({
      profileId, status: 'created', amountMinor: 5_000_000, currency: 'INR', gstRateBasisPoints: 1800, taxableMinor: 4_237_288, gstMinor: 762_712,
      seatHeldUntil: '2027-01-05T06:30:00.000Z', termsVersion: TERMS, termsAcceptedAt: NOW.toISOString(), billingStateCode: '29',
      paidAt: null, refundDueReason: null, accountSubscriptionId: null,
    })
    expect(order.providerOrderId).toBe(`pln_${order.id.replace(/-/g, '')}`)
    await expect(seats()).resolves.toBe(1)
    const audits = await db.query(`select action, to_status, amount_minor::int as amount_minor from public.payment_audit_events where subject_type = 'lifetime_plan_order' and subject_id = $1`, [order.id])
    expect(audits).toEqual([{ action: 'checkout_created', to_status: 'created', amount_minor: 5_000_000 }])
  })

  it('gives a double click the same order back, with the latest billing details', async () => {
    const profileId = member()
    const first = await create(profileId)
    const second = await create(profileId, minutes(1), { stateCode: '07' })
    expect(second).toMatchObject({ reused: true, order: { id: first.order.id, billingStateCode: '07' } })
    await expect(seats()).resolves.toBe(1)
  })

  it('refuses billing details that cannot go on a GST invoice', async () => {
    await expect(create(member(), NOW, {})).rejects.toMatchObject({ name: 'FoundingBillingDetailsError', reason: 'billing_state_required' })
    expect(await db.query(`select id from public.lifetime_plan_orders`)).toHaveLength(0)
  })

  it('takes no new order from the end date on, and honours a payment started before it', async () => {
    const early = await create(member(), minutes(-10, new Date(ENDS_AT)))
    const late = new Date(ENDS_AT)
    await expect(offer(member(), late)).resolves.toEqual({ open: false, reason: 'ended' })
    await expect(closedReason(create(member(), late))).resolves.toBe('ended')
    await expect(pay(early.order.id, { now: minutes(5, late) })).resolves.toMatchObject({ kind: 'honoured', order: { status: 'paid' } })
  })
})

describe('the limit', () => {
  it('counts paid and held places, refuses the next member, and frees a place when a hold is released or runs out', async () => {
    await setSettings({ enabled: true, seatLimit: 2, endsAt: ENDS_AT })
    const [a, b, c, d] = [member(), member(), member(), member()]
    const first = await create(a)
    const second = await create(b)
    await pay(second.order.id)
    await expect(seats()).resolves.toBe(2)
    await expect(offer(c)).resolves.toEqual({ open: false, reason: 'sold_out' })
    await expect(closedReason(create(c))).resolves.toBe('sold_out')

    // The open order is abandoned: its place is free at once.
    await expect(inTx((tx) => repo.releaseLifetimeHold(tx, { orderId: first.order.id, release: 'cancelled' }))).resolves.toMatchObject({ released: true, order: { status: 'cancelled', seatHeldUntil: null } })
    await expect(inTx((tx) => repo.releaseLifetimeHold(tx, { orderId: first.order.id, release: 'failed' }))).resolves.toMatchObject({ released: false, order: { status: 'cancelled' } })
    const third = await create(c, minutes(1))
    await expect(closedReason(create(d, minutes(2)))).resolves.toBe('sold_out')

    // The hold runs out after 30 minutes: the place is free by time, and the next order marks the old one expired.
    await expect(seats(minutes(31))).resolves.toBe(1)
    await expect(create(d, minutes(31))).resolves.toMatchObject({ reused: false })
    const [expired] = await db.query(`select status, seat_held_until, failure_reason from public.lifetime_plan_orders where id = $1`, [third.order.id])
    expect(expired).toEqual({ status: 'expired', seat_held_until: null, failure_reason: 'seat_hold_expired' })
  })

  it('counts and takes every place under one advisory lock, taken before anything is read', async () => {
    await setSettings({ enabled: true, seatLimit: 5, endsAt: ENDS_AT })
    const seen: string[] = []
    const recording = (tx: Tx): Tx => ({ query: (text, values) => { seen.push(text.replace(/\s+/g, ' ').trim()); return tx.query(text, values) } })
    await inTx((tx) => repo.createLifetimeOrder(recording(tx), { profileId: member(), now: NOW, termsVersion: TERMS, billing: BILLING }))
    expect(seen[0]).toMatch(/^select pg_advisory_xact_lock\(hashtextextended\(\$1::text, 0\)\)$/)
    expect(seen[1]).toMatch(/from public\.site_settings where key = 'founding_member_plan' for share$/)
    expect(seen.findIndex((sql) => sql.startsWith('insert into public.lifetime_plan_orders'))).toBeGreaterThan(seen.findIndex((sql) => sql.includes('count(*)::int as taken')))

    // With the switch off, nothing after the settings read runs.
    await setSettings({ enabled: false, seatLimit: 5, endsAt: ENDS_AT })
    seen.length = 0
    await expect(closedReason(inTx((tx) => repo.createLifetimeOrder(recording(tx), { profileId: member(), now: NOW, termsVersion: TERMS, billing: BILLING })))).resolves.toBe('switched_off')
    expect(seen).toHaveLength(2)
  })

  // PGlite runs one transaction at a time, so this checks the counting under the lock; the lock itself (above) is
  // what keeps two Aurora connections from both taking the last place.
  it('gives the last place to exactly one of many members trying at the same moment', async () => {
    await setSettings({ enabled: true, seatLimit: 5, endsAt: ENDS_AT })
    const racers = Array.from({ length: 12 }, () => member())
    const results = await Promise.all(racers.map((profileId) => closedReason(create(profileId))))
    expect(results.filter((result) => result === 'created')).toHaveLength(5)
    expect(results.filter((result) => result === 'sold_out')).toHaveLength(7)
    await expect(seats()).resolves.toBe(5)
    expect(await db.query(`select id from public.lifetime_plan_orders`)).toHaveLength(5)
  })

  it('keeps one open order for a member clicking twice at the same moment', async () => {
    await setSettings({ enabled: true, seatLimit: 5, endsAt: ENDS_AT })
    const profileId = member()
    const [one, two] = await Promise.all([create(profileId), create(profileId)])
    expect(one.order.id).toBe(two.order.id)
    expect([one.reused, two.reused].sort()).toEqual([false, true])
    await expect(seats()).resolves.toBe(1)
  })

  it('has the database refuse a second open order and a second honoured paid order for one member', async () => {
    await setSettings({ enabled: true, seatLimit: 5, endsAt: ENDS_AT })
    const profileId = member()
    const { order } = await create(profileId)
    const copy = (status: string, extra = '') => db.query(
      `insert into public.lifetime_plan_orders (profile_id, amount_minor, gst_rate_basis_points, taxable_minor, gst_minor, provider_order_id, status, seat_held_until, terms_version, terms_accepted_at${extra ? ', paid_at, paid_amount_minor' : ''})
       values ($1, 5000000, 1800, 4237288, 762712, 'pln_' || replace(gen_random_uuid()::text, '-', ''), $2, ${status === 'created' ? `now() + interval '30 minutes'` : 'null'}, 'x', now()${extra})`,
      [profileId, status],
    )
    await expect(copy('created')).rejects.toThrow(/lifetime_plan_orders_open_order_key/)
    await pay(order.id)
    await expect(copy('paid', ', now(), 5000000')).rejects.toThrow(/lifetime_plan_orders_honoured_paid_key/)
  })

  it('returns a late payment in full when the place was taken by someone else after the hold ran out', async () => {
    await setSettings({ enabled: true, seatLimit: 1, endsAt: ENDS_AT })
    const [slow, quick] = [member(), member()]
    const late = await create(slow)
    const taken = await create(quick, minutes(40))
    const outcome = await pay(late.order.id, { now: minutes(41) })
    expect(outcome).toMatchObject({ kind: 'refund_due', reason: 'over_limit', order: { status: 'paid', refundDueReason: 'over_limit' } })
    await expect(seats(minutes(41))).resolves.toBe(1)
    await expect(pay(taken.order.id, { now: minutes(42) })).resolves.toMatchObject({ kind: 'honoured' })
    await expect(grant(late.order.id)).rejects.toBeInstanceOf(repo.LifetimeOrderStateError)
  })

  it('honours a late payment when a place is still free', async () => {
    await setSettings({ enabled: true, seatLimit: 2, endsAt: ENDS_AT })
    const { order } = await create(member())
    await expect(pay(order.id, { now: minutes(90) })).resolves.toMatchObject({ kind: 'honoured', order: { status: 'paid', seatHeldUntil: null } })
  })
})

describe('payments', () => {
  beforeEach(() => setSettings({ enabled: true, seatLimit: 50, endsAt: ENDS_AT }))

  it('returns a wrong amount in full and keeps no place for it', async () => {
    const { order } = await create(member())
    await expect(pay(order.id, { amount: 4_999_900 })).resolves.toMatchObject({ kind: 'refund_due', reason: 'wrong_amount', order: { paidAmountMinor: 4_999_900 } })
    await expect(seats()).resolves.toBe(0)
  })

  it('returns a payment from a member who already has the plan', async () => {
    const profileId = member()
    const first = await create(profileId)
    // The first checkout's hold runs out; the member starts again and then both payments arrive.
    const second = await create(profileId, minutes(45))
    await expect(pay(first.order.id, { now: minutes(46) })).resolves.toMatchObject({ kind: 'honoured' })
    await expect(pay(second.order.id, { now: minutes(47) })).resolves.toMatchObject({ kind: 'refund_due', reason: 'already_member' })
    await expect(offer(profileId, minutes(48))).resolves.toEqual({ open: false, reason: 'already_member' })
    await expect(closedReason(create(profileId, minutes(48)))).resolves.toBe('already_member')
  })

  it('records a repeated notice once and flags a second payment on a paid order', async () => {
    const { order } = await create(member())
    await pay(order.id, { paymentId: 'pay_placeholder_1' })
    await expect(pay(order.id, { paymentId: 'pay_placeholder_1' })).resolves.toMatchObject({ kind: 'already_recorded' })
    await expect(pay(order.id, { paymentId: 'pay_placeholder_2' })).resolves.toMatchObject({ kind: 'other_payment', order: { providerPaymentId: 'pay_placeholder_1' } })
  })

  it('returns the payment of a member whose account was closed meanwhile', async () => {
    const [profile] = await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder Leaver') returning id`)
    const { order } = await create(String(profile!.id))
    await db.query(`delete from public.profiles where id = $1`, [profile!.id])
    await expect(pay(order.id)).resolves.toMatchObject({ kind: 'refund_due', reason: 'account_closed', order: { profileId: null } })
  })
})

describe('lifetime access and refunds', () => {
  beforeEach(() => setSettings({ enabled: true, seatLimit: 1, endsAt: ENDS_AT }))

  it('grants a Creator Pro row with no end date that the expiry sweep never ends, once', async () => {
    const profileId = member()
    const { order } = await create(profileId)
    await pay(order.id)
    await expect(inTx((tx) => repo.isLifetimeMember(tx, profileId, NOW))).resolves.toBe(false)
    const granted = await grant(order.id)
    expect(granted.created).toBe(true)
    const [row] = await db.query(`select * from public.account_subscriptions where id = $1`, [granted.accessId])
    expect(row).toMatchObject({ profile_id: profileId, plan_code: 'creator_pro', status: 'active', billing_provider: 'lifetime', provider_subscription_id: order.providerOrderId, current_period_ends_at: null })
    await expect(grant(order.id)).resolves.toMatchObject({ created: false, accessId: granted.accessId })

    const farFuture = new Date('2090-01-01T00:00:00.000Z')
    await expect(inTx((tx) => repo.isLifetimeMember(tx, profileId, farFuture))).resolves.toBe(true)
    await inTx(async (tx) => {
      const store = createSqlBillingStore(tx as never)
      expect(await store.expireLapsedAccess(null, farFuture)).toEqual([])
      expect(await store.getCurrentAccess({ kind: 'profile', profileId }, farFuture)).toMatchObject({ id: granted.accessId, billingProvider: 'lifetime', periodEndsAt: null })
    })
  })

  it('does not start while a Creator Pro plan on Cashfree auto-pay is current (the service stops it first)', async () => {
    const profileId = member()
    await db.query(
      `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, provider_subscription_id, current_period_started_at, current_period_ends_at)
       values ($1, 'creator_pro', 'active', 'cashfree', 'snss_placeholder_current', now(), $2)`,
      [profileId, '2027-03-01T00:00:00.000Z'],
    )
    const { order } = await create(profileId)
    await pay(order.id)
    await expect(grant(order.id)).rejects.toBeInstanceOf(repo.LifetimeCurrentPlanError)
    expect(await db.query(`select id from public.account_subscriptions where billing_provider = 'lifetime'`)).toHaveLength(0)
  })

  it('gives the place back and ends access when the refund is confirmed', async () => {
    const [buyer, waiting] = [member(), member()]
    const { order } = await create(buyer)
    await pay(order.id)
    const { accessId } = await grant(order.id)
    await expect(offer(waiting)).resolves.toEqual({ open: false, reason: 'sold_out' })
    await expect(inTx((tx) => repo.releaseLifetimeHold(tx, { orderId: order.id, release: 'cancelled' }))).resolves.toMatchObject({ released: false })

    const later = minutes(60 * 24 * 3)
    const refunded = await refund(order.id, later)
    expect(refunded).toMatchObject({ changed: true, order: { status: 'refunded', refundStatus: 'processed', refundedAt: later.toISOString() } })
    const [access] = await db.query(`select status, current_period_ends_at from public.account_subscriptions where id = $1`, [accessId])
    expect(access).toMatchObject({ status: 'cancelled' })
    expect(new Date(String(access!.current_period_ends_at)).toISOString()).toBe(later.toISOString())
    await expect(inTx((tx) => repo.isLifetimeMember(tx, buyer, later))).resolves.toBe(false)
    const [stored] = await db.query(`select access_revoked_at from public.lifetime_plan_orders where id = $1`, [order.id])
    expect(stored!.access_revoked_at).not.toBeNull()

    // The place is back in the limit.
    await expect(seats(later)).resolves.toBe(0)
    await expect(offer(waiting, later)).resolves.toMatchObject({ open: true, seatsLeft: 1 })
    await expect(create(waiting, later)).resolves.toMatchObject({ reused: false })
    await expect(refund(order.id, later)).resolves.toMatchObject({ changed: false })
    await expect(grant(order.id, later)).rejects.toBeInstanceOf(repo.LifetimeOrderStateError)
  })

  it('refunds a payment that was due back without touching any access, and refuses to refund an unpaid order', async () => {
    await setSettings({ enabled: true, seatLimit: 5, endsAt: ENDS_AT })
    const { order } = await create(member())
    await expect(refund(order.id)).rejects.toBeInstanceOf(repo.LifetimeOrderStateError)
    await pay(order.id, { amount: 100 })
    await expect(refund(order.id)).resolves.toMatchObject({ changed: true, order: { status: 'refunded', refundDueReason: 'wrong_amount' } })
  })

  it('revokes access on its own, once', async () => {
    const profileId = member()
    const { order } = await create(profileId)
    await pay(order.id)
    await grant(order.id)
    await expect(inTx((tx) => repo.revokeLifetimeAccess(tx, { orderId: order.id, now: minutes(5) }))).resolves.toMatchObject({ changed: true })
    await expect(inTx((tx) => repo.revokeLifetimeAccess(tx, { orderId: order.id, now: minutes(6) }))).resolves.toMatchObject({ changed: false })
    await expect(inTx((tx) => repo.isLifetimeMember(tx, profileId, minutes(7)))).resolves.toBe(false)
  })
})

describe('migration 0118 checks', () => {
  it('refuses an order id without the pln_ prefix, an amount that is not price + GST, and a hold on a closed order', async () => {
    const insert = (columns: Record<string, string>) => {
      const base: Record<string, string> = {
        profile_id: `'${members[0]}'`, amount_minor: '5000000', gst_rate_basis_points: '1800', taxable_minor: '4237288', gst_minor: '762712',
        provider_order_id: `'pln_' || replace(gen_random_uuid()::text, '-', '')`, status: `'created'`, seat_held_until: `now()`, terms_version: `'x'`, terms_accepted_at: 'now()',
        ...columns,
      }
      return db.query(`insert into public.lifetime_plan_orders (${Object.keys(base).join(', ')}) values (${Object.values(base).join(', ')})`)
    }
    await expect(insert({ provider_order_id: `'crs_' || replace(gen_random_uuid()::text, '-', '')` })).rejects.toThrow(/lifetime_plan_orders_provider_order_check/)
    await expect(insert({ gst_minor: '1' })).rejects.toThrow(/lifetime_plan_orders_amount_check/)
    await expect(insert({ status: `'cancelled'` })).rejects.toThrow(/lifetime_plan_orders_hold_check/)
    await expect(insert({ currency: `'USD'` })).rejects.toThrow(/lifetime_plan_orders_currency_check/)
    await expect(insert({ status: `'paid'`, seat_held_until: 'null' })).rejects.toThrow(/lifetime_plan_orders_paid_check/)
  })

  it('lets a tax invoice belong to exactly one course order or one lifetime order', async () => {
    const [row] = await db.query(`select gen_random_uuid() as id`)
    const invoice = (orderColumns: string) => db.query(
      `insert into public.tax_invoices (invoice_number, financial_year, sequence_number, ${orderColumns ? 'lifetime_order_id, ' : ''}invoice_date, supplier, buyer_name,
         place_of_supply_code, place_of_supply_name, supply_type, sac, description, currency, gst_rate_basis_points, taxable_minor, igst_minor, total_minor)
       values ('SNS/26-27/999999', '2026-27', 999999, ${orderColumns ? `'${orderColumns}', ` : ''}'2027-01-05', '{}', 'Placeholder Member',
         '29', 'Karnataka', 'inter_state', '999293', 'Founding Member, Lifetime', 'INR', 1800, 4237288, 762712, 5000000)`,
    )
    await expect(invoice('')).rejects.toThrow(/tax_invoices_one_order_check/)
    await expect(invoice(String(row!.id))).rejects.toThrow(/tax_invoices_lifetime_order_id_fkey/)
  })

  it('keeps a current lifetime row a member’s Creator Pro without an end date', async () => {
    await expect(db.query(
      `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, provider_subscription_id, current_period_ends_at)
       values ($1, 'creator_pro', 'active', 'lifetime', 'pln_' || replace(gen_random_uuid()::text, '-', ''), now() + interval '1 year')`,
      [members[0]],
    )).rejects.toThrow(/account_subscriptions_lifetime_check/)
  })
})
