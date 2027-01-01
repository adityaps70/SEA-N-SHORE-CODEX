import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import type { CheckoutClient, CreateCheckoutInput, PaymentGateway, RefundInput } from '@/features/payments/types'

/**
 * What the Founding Member card shows on Pricing and Plan & billing, and the admin buyer list, against the real schema
 * (PGlite, every migration) with a fake Cashfree: hidden while off or after the end date, the real places left, "Sold
 * out", and the buyer's own plan (refund within 7 days, invoice) even after the sale closes. Placeholder members only.
 */

let db: TestDatabase

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))

const { createFoundingMemberService } = await import('./founding-member-service')
const { createFoundingMemberRepository, recordLifetimeSecondPayment } = await import('./founding-member-repository')
const { FOUNDING_MEMBER_TERMS_VERSION } = await import('./founding-member-terms')
const { FOUNDING_MEMBER_PRICE_MINOR } = await import('./founding-member')
const { FoundingMemberCard } = await import('./components/founding-member-card')
const { SITE_SETTING_DEFAULTS } = await import('@/features/site-settings/schemas')

const NOW = new Date('2027-01-05T06:00:00.000Z')
const ENDS_AT = '2027-02-28T18:29:59.000Z'
const days = (count: number) => new Date(NOW.getTime() + count * 24 * 60 * 60_000)

let members: string[] = []
let clock = NOW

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
  refund: vi.fn(async (input: RefundInput) => ({ providerRefundId: `cfrf_${input.refundId}`, status: 'processed' as const })),
  verifyWebhook: () => true,
}

const service = () => createFoundingMemberService({
  getGateway: async () => gateway as unknown as PaymentGateway,
  hasPendingPlanSignUp: async () => false,
  stopAutoPay: async () => undefined,
  now: () => clock,
  siteUrl: () => 'https://www.example.invalid',
  log: () => undefined,
})
const repository = createFoundingMemberRepository()

async function settings(value: { enabled: boolean; seatLimit: number; endsAt: string | null }) {
  await db.query(
    `insert into public.site_settings (key, value) values ('founding_member_plan', $1::jsonb)
     on conflict (key) do update set value = excluded.value`,
    [JSON.stringify(value)],
  )
}

/** A member buys and Cashfree's webhook says paid. */
async function buy(profileId: string) {
  const started = await service().startCheckout({
    profileId,
    customer: { id: profileId, email: 'placeholder@example.invalid', phone: '+919999999999', name: 'Placeholder Member' },
    billing: { stateCode: '27' },
    termsVersion: FOUNDING_MEMBER_TERMS_VERSION,
  })
  const [row] = await db.query(`select provider_order_id from public.lifetime_plan_orders where id = $1`, [started.orderId])
  const result = await db.transaction((query) => service().applyGatewayEvent({ query: async (text: string, values?: readonly unknown[]) => ({ rows: await query(text, values) }) } as never, {
    kind: 'payment_succeeded',
    provider: 'cashfree',
    providerOrderId: String(row!.provider_order_id),
    providerPaymentId: `cfpay_${started.orderId.slice(0, 8)}`,
    amountMinor: FOUNDING_MEMBER_PRICE_MINOR,
    currency: 'INR',
    occurredAt: clock.toISOString(),
  }))
  if (result.afterCommit) await result.afterCommit()
  return started.orderId
}

beforeAll(async () => {
  db = await createTestDatabase()
  const values = Array.from({ length: 6 }, (_, index) => `(gen_random_uuid(), 'Placeholder Member ${index + 1}', 'placeholder-member-${index + 1}')`).join(', ')
  members = (await db.query(`insert into public.profiles (id, full_name, slug) values ${values} returning id`)).map((row) => String(row.id))
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('Founding Member card and buyer list', () => {
  it('is hidden while the switch is off, and shows the real places left when on', async () => {
    expect(await repository.card(null, NOW)).toEqual({ visible: false })
    expect(await repository.card(members[0]!, NOW)).toEqual({ visible: false })

    await settings({ enabled: true, seatLimit: 2, endsAt: ENDS_AT })
    expect(await repository.card(null, NOW)).toEqual({ visible: true, status: 'open', seatLimit: 2, seatsLeft: 2, endsAt: ENDS_AT })
  })

  it('shows the buyer their own plan, refund and invoice, and everyone else one place fewer', async () => {
    clock = NOW
    const orderId = await buy(members[0]!)

    const own = await repository.card(members[0]!, NOW)
    expect(own).toMatchObject({ visible: true, status: 'member', seatsLeft: 1 })
    if (own.visible && own.status === 'member') {
      expect(own.order).toMatchObject({ id: orderId, accessStarted: true, refundable: true, refundStatus: null, refundUntil: days(7).toISOString() })
      expect(own.order?.invoiceId).toEqual(expect.any(String))
    }
    expect(await repository.card(members[1]!, NOW)).toMatchObject({ status: 'open', seatsLeft: 1 })
  })

  it('says Sold out when every place is taken', async () => {
    await buy(members[1]!)
    expect(await repository.card(null, NOW)).toMatchObject({ visible: true, status: 'sold_out', seatsLeft: 0, seatLimit: 2 })
    expect(await repository.card(members[2]!, NOW)).toMatchObject({ status: 'sold_out' })
  })

  it('closes the refund after 7 days', async () => {
    const later = await repository.card(members[0]!, days(8))
    expect(later).toMatchObject({ status: 'member' })
    if (later.visible && later.status === 'member') expect(later.order?.refundable).toBe(false)
  })

  it('hides the card after the end date or when switched off, but buyers still see their own plan', async () => {
    const afterEnd = new Date(new Date(ENDS_AT).getTime() + 1000)
    expect(await repository.card(null, afterEnd)).toEqual({ visible: false })
    expect(await repository.card(members[0]!, afterEnd)).toMatchObject({ visible: true, status: 'member' })

    await settings({ enabled: false, seatLimit: 2, endsAt: ENDS_AT })
    expect(await repository.card(members[3]!, NOW)).toEqual({ visible: false })
    expect(await repository.card(members[1]!, NOW)).toMatchObject({ visible: true, status: 'member' })
  })

  it('lists every paid order for admins with the buyer, invoice number and state; a refund ends the plan card', async () => {
    const list = await repository.adminOrders()
    expect(list).toHaveLength(2)
    expect(list.map((order) => order.buyerSlug).sort()).toEqual(['placeholder-member-1', 'placeholder-member-2'])
    expect(list.every((order) => order.status === 'paid' && order.invoiceNumber && order.accessGrantedAt)).toBe(true)
    expect(list.every((order) => order.secondPayment === false)).toBe(true)

    const second = list.find((order) => order.buyerSlug === 'placeholder-member-2')!
    await db.transaction((query) => recordLifetimeSecondPayment({ query: async (text: string, values?: readonly unknown[]) => ({ rows: await query(text, values) }) } as never, { orderId: second.id, providerPaymentId: 'cfpay_second', amountMinor: FOUNDING_MEMBER_PRICE_MINOR }))
    expect((await repository.adminOrders()).find((order) => order.id === second.id)?.secondPayment).toBe(true)

    const first = list.find((order) => order.buyerSlug === 'placeholder-member-1')!
    await service().refund({ orderId: first.id, actor: { type: 'admin', profileId: null }, reason: 'admin: placeholder test' })
    expect((await repository.adminOrders()).find((order) => order.id === first.id)?.status).toBe('refunded')
    expect(await repository.card(members[0]!, NOW)).toEqual({ visible: false })
  })
})

describe('Founding Member card before migration 0118', () => {
  it('is hidden, without an error, when the tables are not there yet', async () => {
    const old = await createTestDatabase({ skipMigrations: ['0118_lifetime_plan.sql'] })
    const previous = db
    db = old
    try {
      expect(await repository.card(null, NOW)).toEqual({ visible: false })
      expect(await repository.card(members[0]!, NOW)).toEqual({ visible: false })
    } finally {
      db = previous
      await old.close()
    }
  }, 120_000)
})

describe('the last date on the card comes from the Admin setting (owner, 1 Jan 2027)', () => {
  /** The card as Pricing and Plan & billing render it for a visitor, from the saved setting. */
  async function cardText() {
    const state = await repository.card(null, NOW)
    if (!state.visible) throw new Error('card hidden')
    return renderToStaticMarkup(createElement(FoundingMemberCard, { state }))
  }

  it('shows the saved date in India time, and follows the setting when Admin changes it', async () => {
    // The default: 31 March 2027, 11:59 PM India time, which is 18:29 UTC on the same day; the card must say that day.
    await settings({ ...SITE_SETTING_DEFAULTS.founding_member_plan, enabled: true })
    const saved = await cardText()
    expect(saved).toContain('Available until 31 March 2027')

    await settings({ enabled: true, seatLimit: 10, endsAt: '2027-02-28T18:29:00.000Z' })
    const changed = await cardText()
    expect(changed).toContain('Available until 28 February 2027')
    expect(changed).not.toContain('31 March')
  })
})
