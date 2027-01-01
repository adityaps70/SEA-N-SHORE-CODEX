import type { QueryResultRow } from 'pg'
import { query as databaseQuery, withTransaction as databaseTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { recordPaymentAudit, type PaymentAuditActorType } from '@/features/payments/audit'
import { gatewayOrderId } from '@/features/payments/order-ids'
import { GATEWAY_ORDER_LIFETIME_MINUTES } from '@/features/payments/event-payment-rules'
import { parseSiteSetting, SITE_SETTING_DEFAULTS, type FoundingMemberPlanSetting } from '@/features/site-settings/schemas'
import { resolveOrderBilling, sameBilling, type BillingInput, type BillingRefusal } from '@/features/tax/billing'
import {
  FOUNDING_MEMBER_CURRENCY,
  FOUNDING_MEMBER_OFFER_CODE,
  FOUNDING_MEMBER_PLAN_CODE,
  FOUNDING_MEMBER_PRICE_MINOR,
  FOUNDING_MEMBER_REFUND_DAYS,
  FoundingOfferClosedError,
  foundingMemberGstSplit,
  foundingOfferState,
  LIFETIME_BILLING_PROVIDER,
  seatHoldEndsAt,
  type FoundingOfferState,
  type LifetimeHoldRelease,
  type LifetimeOrderStatus,
  type LifetimeRefundDueReason,
} from './founding-member'

/**
 * Founding Member, Lifetime: the orders (public.lifetime_plan_orders, migration 0118), the places, and lifetime access
 * (an account_subscriptions Creator Pro row with billing_provider 'lifetime' and no end date). No Cashfree calls here.
 *
 * Every function that changes something takes the transaction client of its caller, so the change and its
 * payment_audit_events row commit together, and takes the same three locks in the same order: the offer's advisory
 * lock (every place is counted and taken under it, so two members can never both get the last place), then the order
 * row, then the member's billing lock (the one the subscription ledger takes, subscription-store.lockSubject).
 *
 * The switch: creating an order reads the setting inside the transaction and refuses while it is off, before anything
 * else is read or written. Access can only be granted for a paid order, and an order can only exist once it was
 * created while the switch was on, so with the switch off nothing here can start.
 */

type Client = Pick<DatabaseQueryClient, 'query'>
type Row = QueryResultRow & Record<string, unknown>

const OFFER_LOCK = `lifetime_plan:${FOUNDING_MEMBER_OFFER_CODE}`
const CURRENT_STATUSES_SQL = `('trialing', 'active', 'past_due')`

/** Places taken at $1: honoured paid orders plus open orders whose hold has not run out. $2 leaves one order out. */
const SEATS_TAKEN_SQL = `
  select count(*)::int as taken
  from public.lifetime_plan_orders o
  where o.offer_code = '${FOUNDING_MEMBER_OFFER_CODE}'
    and o.id is distinct from $2::uuid
    and ((o.status = 'paid' and o.refund_due_reason is null)
      or (o.status = 'created' and o.seat_held_until > $1::timestamptz))`

export type LifetimeOrder = {
  id: string
  profileId: string | null
  providerOrderId: string
  /** Cashfree's payment session for the open order, so a second click reopens the same checkout. */
  providerSessionId: string | null
  status: LifetimeOrderStatus
  amountMinor: number
  currency: typeof FOUNDING_MEMBER_CURRENCY
  gstRateBasisPoints: number
  taxableMinor: number
  gstMinor: number
  seatHeldUntil: string | null
  termsVersion: string
  termsAcceptedAt: string
  billingStateCode: string | null
  billingCompany: string | null
  billingGstin: string | null
  providerPaymentId: string | null
  paidAt: string | null
  paidAmountMinor: number | null
  failureReason: string | null
  refundDueReason: LifetimeRefundDueReason | null
  refundStatus: string | null
  providerRefundId: string | null
  refundedAt: string | null
  accountSubscriptionId: string | null
  accessGrantedAt: string | null
  accessRevokedAt: string | null
  createdAt: string
}

export type LifetimeActor = { type: PaymentAuditActorType; profileId?: string | null }

export class FoundingBillingDetailsError extends Error {
  constructor(readonly reason: BillingRefusal) {
    super(reason)
    this.name = 'FoundingBillingDetailsError'
  }
}

export class LifetimeOrderNotFoundError extends Error {
  constructor() {
    super('lifetime_order_not_found')
    this.name = 'LifetimeOrderNotFoundError'
  }
}

/** The order is not in a state that allows this step (e.g. refunding an order that was never paid). */
export class LifetimeOrderStateError extends Error {
  constructor(readonly status: LifetimeOrderStatus, readonly step: string) {
    super(`lifetime_order_${step}_not_allowed_${status}`)
    this.name = 'LifetimeOrderStateError'
  }
}

/**
 * The member still has a Creator Pro plan on Cashfree auto-pay (monthly, yearly or an auto-pay trial). Lifetime access
 * starts only once that auto-pay has been stopped at Cashfree and the plan ended (founding-member-service.ts does both
 * outside the database transaction, then grants again). A trial or plan given without auto-pay is simply ended by
 * grantLifetimeAccess itself.
 */
export class LifetimeCurrentPlanError extends Error {
  constructor(readonly accessId: string, readonly billingProvider: string | null = null) {
    super('lifetime_current_plan_exists')
    this.name = 'LifetimeCurrentPlanError'
  }
}

const iso = (value: unknown) => (value === null || value === undefined ? null : new Date(value instanceof Date ? value.getTime() : String(value)).toISOString())
const text = (value: unknown) => (value === null || value === undefined ? null : String(value))
const num = (value: unknown) => (value === null || value === undefined ? null : Number(value))

export function mapLifetimeOrder(row: Row): LifetimeOrder {
  return {
    id: String(row.id),
    profileId: text(row.profile_id),
    providerOrderId: String(row.provider_order_id),
    providerSessionId: text(row.provider_session_id),
    status: String(row.status) as LifetimeOrderStatus,
    amountMinor: Number(row.amount_minor),
    currency: FOUNDING_MEMBER_CURRENCY,
    gstRateBasisPoints: Number(row.gst_rate_basis_points),
    taxableMinor: Number(row.taxable_minor),
    gstMinor: Number(row.gst_minor),
    seatHeldUntil: iso(row.seat_held_until),
    termsVersion: String(row.terms_version),
    termsAcceptedAt: iso(row.terms_accepted_at)!,
    billingStateCode: text(row.billing_state_code),
    billingCompany: text(row.billing_company),
    billingGstin: text(row.billing_gstin),
    providerPaymentId: text(row.provider_payment_id),
    paidAt: iso(row.paid_at),
    paidAmountMinor: num(row.paid_amount_minor),
    failureReason: text(row.failure_reason),
    refundDueReason: text(row.refund_due_reason) as LifetimeRefundDueReason | null,
    refundStatus: text(row.refund_status),
    providerRefundId: text(row.provider_refund_id),
    refundedAt: iso(row.refunded_at),
    accountSubscriptionId: text(row.account_subscription_id),
    accessGrantedAt: iso(row.access_granted_at),
    accessRevokedAt: iso(row.access_revoked_at),
    createdAt: iso(row.created_at)!,
  }
}

async function rows(client: Client, sql: string, values: readonly unknown[] = []) {
  return (await client.query<Row>(sql, values)).rows
}

function storedSetting(value: unknown) {
  return typeof value === 'string' ? JSON.parse(value) as unknown : value
}

async function lockOffer(client: Client) {
  await client.query(`select pg_advisory_xact_lock(hashtextextended($1::text, 0))`, [OFFER_LOCK])
}

/** The member's billing lock: the same key subscription-store.lockSubject uses for a member. */
async function lockMemberBilling(client: Client, profileId: string) {
  await client.query(`select pg_advisory_xact_lock(hashtextextended($1::text, 0))`, [`billing:profile:${profileId}`])
}

async function audit(client: Client, actor: LifetimeActor, order: LifetimeOrder, action: string, extra: { fromStatus?: string | null; details?: Record<string, unknown> } = {}) {
  await recordPaymentAudit(client as DatabaseQueryClient, {
    actorType: actor.type,
    actorProfileId: actor.profileId ?? null,
    subjectType: 'lifetime_plan_order',
    subjectId: order.id,
    action,
    fromStatus: extra.fromStatus ?? null,
    toStatus: order.status,
    amountMinor: order.amountMinor,
    currency: order.currency,
    provider: 'cashfree',
    providerReference: order.providerOrderId,
    details: { profileId: order.profileId, offer: FOUNDING_MEMBER_OFFER_CODE, ...extra.details },
  })
}

/** The admin settings, read inside the caller's transaction (shared lock, so a change waits for this transaction). */
export async function readFoundingSettings(client: Client): Promise<FoundingMemberPlanSetting> {
  const [row] = await rows(client, `select value from public.site_settings where key = 'founding_member_plan' for share`)
  return parseSiteSetting('founding_member_plan', row ? storedSetting(row.value) : undefined)
}

export async function countSeatsTaken(client: Client, now: Date, exceptOrderId: string | null = null) {
  const [row] = await rows(client, SEATS_TAKEN_SQL, [now.toISOString(), exceptOrderId])
  return Number(row?.taken ?? 0)
}

/** True while the member has current lifetime access (a 'lifetime' Creator Pro row without an end date). */
export async function isLifetimeMember(client: Client, profileId: string, now: Date) {
  const found = await rows(
    client,
    `select 1 from public.account_subscriptions
     where profile_id = $1::uuid and billing_provider = '${LIFETIME_BILLING_PROVIDER}'
       and status in ${CURRENT_STATUSES_SQL}
       and (current_period_ends_at is null or current_period_ends_at > $2::timestamptz)
     limit 1`,
    [profileId, now.toISOString()],
  )
  return found.length > 0
}

/** Has the plan, or has a paid order for it that is not being returned (access may not be granted yet). */
async function hasPlanOrPaidOrder(client: Client, profileId: string, now: Date, exceptOrderId: string | null = null) {
  if (await isLifetimeMember(client, profileId, now)) return true
  const paid = await rows(
    client,
    `select 1 from public.lifetime_plan_orders
     where offer_code = '${FOUNDING_MEMBER_OFFER_CODE}' and profile_id = $1::uuid and id is distinct from $2::uuid
       and status = 'paid' and refund_due_reason is null
     limit 1`,
    [profileId, exceptOrderId],
  )
  return paid.length > 0
}

/**
 * Is the offer open for this member (or for a visitor, profileId null) at `now`? Read-only. While the switch is off it
 * answers 'switched_off' without reading anything else.
 */
export async function readFoundingOffer(client: Client, input: { profileId: string | null; now: Date }): Promise<FoundingOfferState> {
  const settings = await readFoundingSettings(client)
  if (!settings.enabled) return { open: false, reason: 'switched_off' }
  return foundingOfferState({
    settings,
    now: input.now,
    seatsTaken: await countSeatsTaken(client, input.now),
    alreadyMember: input.profileId ? await hasPlanOrPaidOrder(client, input.profileId, input.now) : false,
  })
}

async function lockOrder(client: Client, orderId: string) {
  const [row] = await rows(client, `select * from public.lifetime_plan_orders where id = $1::uuid for update`, [orderId])
  if (!row) throw new LifetimeOrderNotFoundError()
  return mapLifetimeOrder(row)
}

/** Ends every open order whose hold ran out (its place is already free by time; this frees the member's open slot). */
async function expireRunOutHolds(client: Client, now: Date) {
  await client.query(
    `update public.lifetime_plan_orders
     set status = 'expired', seat_held_until = null, failure_reason = coalesce(failure_reason, 'seat_hold_expired'), updated_at = now()
     where offer_code = '${FOUNDING_MEMBER_OFFER_CODE}' and status = 'created' and seat_held_until <= $1::timestamptz`,
    [now.toISOString()],
  )
}

export type CreateLifetimeOrderInput = {
  profileId: string
  now: Date
  /** The version of the terms shown before payment, which the member accepted. */
  termsVersion: string
  billing: BillingInput
  actor?: LifetimeActor
}

/**
 * Creates the member's one-time order and holds a place for FOUNDING_MEMBER_SEAT_HOLD_MINUTES, under the offer lock.
 * A double click gets the same open order back (reused). Refuses with FoundingOfferClosedError when the switch is off
 * (checked first, before anything else is read or written), when there is no end date or it has passed, when every
 * place is taken, or when the member already has the plan; with FoundingBillingDetailsError when the billing details
 * cannot go on a GST invoice.
 */
export async function createLifetimeOrder(client: Client, input: CreateLifetimeOrderInput): Promise<{ order: LifetimeOrder; reused: boolean }> {
  await lockOffer(client)
  const settings = await readFoundingSettings(client)
  if (!settings.enabled) throw new FoundingOfferClosedError('switched_off')

  const billing = resolveOrderBilling(input.billing, FOUNDING_MEMBER_CURRENCY)
  if (!billing.ok) throw new FoundingBillingDetailsError(billing.reason)

  await expireRunOutHolds(client, input.now)
  const [open] = await rows(
    client,
    `select * from public.lifetime_plan_orders
     where offer_code = '${FOUNDING_MEMBER_OFFER_CODE}' and profile_id = $1::uuid and status = 'created'
     for update`,
    [input.profileId],
  )

  const state = foundingOfferState({
    settings,
    now: input.now,
    seatsTaken: await countSeatsTaken(client, input.now, open ? String(open.id) : null),
    alreadyMember: await hasPlanOrPaidOrder(client, input.profileId, input.now),
  })
  if (!state.open) throw new FoundingOfferClosedError(state.reason)
  if (open) {
    const reused = mapLifetimeOrder(open)
    const stored = { stateCode: reused.billingStateCode, country: text(open.billing_country), company: reused.billingCompany, gstin: reused.billingGstin }
    if (sameBilling(stored, billing.billing)) return { order: reused, reused: true }
    // The member changed the billing details on a second try: the invoice follows the latest ones.
    const [updated] = await rows(
      client,
      `update public.lifetime_plan_orders
       set billing_state_code = $2::text, billing_country = $3::text, billing_company = $4::text, billing_gstin = $5::text, updated_at = now()
       where id = $1::uuid returning *`,
      [reused.id, billing.billing.stateCode, billing.billing.country, billing.billing.company, billing.billing.gstin],
    )
    return { order: mapLifetimeOrder(updated!), reused: true }
  }

  const id = crypto.randomUUID()
  const split = foundingMemberGstSplit(FOUNDING_MEMBER_PRICE_MINOR)
  const termsVersion = input.termsVersion.trim()
  const [row] = await rows(
    client,
    `insert into public.lifetime_plan_orders (
       id, profile_id, offer_code, plan_code, amount_minor, currency, gst_rate_basis_points, taxable_minor, gst_minor,
       provider, provider_order_id, status, seat_held_until, terms_version, terms_accepted_at,
       billing_state_code, billing_country, billing_company, billing_gstin
     )
     values ($1::uuid, $2::uuid, $3::text, $4::text, $5::bigint, $6::text, $7::int, $8::bigint, $9::bigint,
       'cashfree', $10::text, 'created', $11::timestamptz, $12::text, $13::timestamptz, $14::text, $15::text, $16::text, $17::text)
     returning *`,
    [
      id, input.profileId, FOUNDING_MEMBER_OFFER_CODE, FOUNDING_MEMBER_PLAN_CODE, split.amountMinor, FOUNDING_MEMBER_CURRENCY,
      split.rateBasisPoints, split.taxableMinor, split.gstMinor, gatewayOrderId('plan', id), seatHoldEndsAt(input.now).toISOString(),
      termsVersion, input.now.toISOString(), billing.billing.stateCode, billing.billing.country, billing.billing.company, billing.billing.gstin,
    ],
  )
  const order = mapLifetimeOrder(row!)
  await audit(client, input.actor ?? { type: 'member', profileId: input.profileId }, order, 'checkout_created', {
    details: { seatHeldUntil: order.seatHeldUntil, seatsLeftBefore: state.seatsLeft, termsVersion },
  })
  return { order, reused: false }
}

/**
 * Ends an open order without a payment (the payment failed, the member left, or the hold ran out); its place is free
 * at once. Any other status is returned as it is (a payment may already have arrived).
 */
export async function releaseLifetimeHold(client: Client, input: { orderId: string; release: LifetimeHoldRelease; reason?: string | null; actor?: LifetimeActor }) {
  await lockOffer(client)
  const current = await lockOrder(client, input.orderId)
  if (current.status !== 'created') return { order: current, released: false }
  const [row] = await rows(
    client,
    `update public.lifetime_plan_orders
     set status = $2::text, seat_held_until = null, failure_reason = $3::text, updated_at = now()
     where id = $1::uuid
     returning *`,
    [input.orderId, input.release, input.reason ? input.reason.slice(0, 500) : null],
  )
  const order = mapLifetimeOrder(row!)
  await audit(client, input.actor ?? { type: 'system' }, order, 'hold_released', { fromStatus: current.status, details: { release: input.release } })
  return { order, released: true }
}

export type MarkLifetimePaidOutcome =
  /** The payment is kept: the member gets lifetime access (grantLifetimeAccess). */
  | { kind: 'honoured'; order: LifetimeOrder }
  /** The payment must be returned in full; the order takes no place. */
  | { kind: 'refund_due'; order: LifetimeOrder; reason: LifetimeRefundDueReason }
  /** The same payment was already recorded (a repeated webhook). Nothing changed. */
  | { kind: 'already_recorded'; order: LifetimeOrder }
  /** The order was already paid by another payment: this second payment must be returned (PR 2 records it). */
  | { kind: 'other_payment'; order: LifetimeOrder }

/**
 * Records a successful payment (from Cashfree's webhook or the return page, PR 2). The end date and the switch are not
 * checked again: a payment started while the offer was open is honoured. The payment is returned in full instead when
 * the amount is wrong, the member already has the plan, their account was closed, or the order's hold had run out and
 * every place has been taken by others since.
 */
export async function markLifetimeOrderPaid(client: Client, input: {
  orderId: string
  providerPaymentId: string
  paidAmountMinor: number
  paidAt: Date
  now: Date
  actor?: LifetimeActor
}): Promise<MarkLifetimePaidOutcome> {
  await lockOffer(client)
  const current = await lockOrder(client, input.orderId)
  if (current.status === 'paid' || current.status === 'refunded') {
    return current.providerPaymentId === input.providerPaymentId
      ? { kind: 'already_recorded', order: current }
      : { kind: 'other_payment', order: current }
  }

  let reason: LifetimeRefundDueReason | null = null
  if (!Number.isSafeInteger(input.paidAmountMinor) || input.paidAmountMinor !== current.amountMinor) reason = 'wrong_amount'
  else if (!current.profileId) reason = 'account_closed'
  else if (await hasPlanOrPaidOrder(client, current.profileId, input.now, current.id)) reason = 'already_member'
  else {
    const holding = current.status === 'created' && current.seatHeldUntil !== null && new Date(current.seatHeldUntil).getTime() > input.now.getTime()
    if (!holding) {
      const settings = await readFoundingSettings(client)
      if ((await countSeatsTaken(client, input.now, current.id)) >= settings.seatLimit) reason = 'over_limit'
    }
  }

  const [row] = await rows(
    client,
    `update public.lifetime_plan_orders
     set status = 'paid', seat_held_until = null, provider_payment_id = $2::text, paid_amount_minor = $3::bigint,
         paid_at = $4::timestamptz, refund_due_reason = $5::text, updated_at = now()
     where id = $1::uuid
     returning *`,
    [current.id, input.providerPaymentId, input.paidAmountMinor, input.paidAt.toISOString(), reason],
  )
  const order = mapLifetimeOrder(row!)
  await audit(client, input.actor ?? { type: 'provider' }, order, reason ? 'paid_refund_due' : 'paid', {
    fromStatus: current.status,
    details: { paidAmountMinor: input.paidAmountMinor, ...(reason ? { refundDueReason: reason } : {}) },
  })
  return reason ? { kind: 'refund_due', order, reason } : { kind: 'honoured', order }
}

/**
 * Records that Cashfree confirmed the full refund of a paid order: the order is 'refunded', its place goes back to the
 * limit, and lifetime access granted for it ends, all in this transaction. A repeated confirmation changes nothing.
 */
export async function markLifetimeOrderRefunded(client: Client, input: {
  orderId: string
  providerRefundId: string
  now: Date
  reason?: string | null
  actor?: LifetimeActor
}) {
  await lockOffer(client)
  const current = await lockOrder(client, input.orderId)
  if (current.status === 'refunded') return { order: current, changed: false }
  if (current.status !== 'paid') throw new LifetimeOrderStateError(current.status, 'refund')
  if (current.accountSubscriptionId && !current.accessRevokedAt) await revokeAccessLocked(client, current, input.now, input.actor ?? { type: 'provider' }, 'refunded')
  const [row] = await rows(
    client,
    `update public.lifetime_plan_orders
     set status = 'refunded', refunded_at = $2::timestamptz, refund_status = 'processed', provider_refund_id = $3::text,
         refund_reason = coalesce(refund_reason, $4::text), updated_at = now()
     where id = $1::uuid
     returning *`,
    [current.id, input.now.toISOString(), input.providerRefundId, input.reason ? input.reason.slice(0, 200) : current.refundDueReason],
  )
  const order = mapLifetimeOrder(row!)
  await audit(client, input.actor ?? { type: 'provider' }, order, 'refunded', { fromStatus: current.status, details: { refundDueReason: current.refundDueReason } })
  return { order, changed: true }
}

/**
 * Starts lifetime access for an honoured paid order: an account_subscriptions Creator Pro row, status 'active',
 * billing_provider 'lifetime', provider_subscription_id = the 'pln_' order id, and no end date. Granting twice returns
 * the same row. Another current plan without auto-pay (a no-payment trial, or a plan an admin gave) ends here, now, with
 * an audit row. A plan on Cashfree auto-pay is never ended here: LifetimeCurrentPlanError, so the service stops the
 * auto-pay at Cashfree first and then grants again.
 */
export async function grantLifetimeAccess(client: Client, input: { orderId: string; now: Date; actor?: LifetimeActor }) {
  await lockOffer(client)
  const order = await lockOrder(client, input.orderId)
  if (order.status !== 'paid' || order.refundDueReason || !order.profileId) throw new LifetimeOrderStateError(order.status, 'grant')
  if (order.accountSubscriptionId && !order.accessRevokedAt) return { order, accessId: order.accountSubscriptionId, created: false }
  if (order.accessRevokedAt) throw new LifetimeOrderStateError(order.status, 'grant')

  await lockMemberBilling(client, order.profileId)
  const now = input.now.toISOString()
  // Frees the "one current row per member" slot from a row that has already lapsed, like the trial start does.
  await client.query(
    `update public.account_subscriptions set status = 'expired', updated_at = now()
     where profile_id = $1::uuid and status in ${CURRENT_STATUSES_SQL}
       and current_period_ends_at is not null and current_period_ends_at <= $2::timestamptz`,
    [order.profileId, now],
  )
  const currentPlans = await rows(
    client,
    `select id, billing_provider, plan_code, status from public.account_subscriptions
     where profile_id = $1::uuid and status in ${CURRENT_STATUSES_SQL}
     for update`,
    [order.profileId],
  )
  const onAutoPay = currentPlans.find((plan) => text(plan.billing_provider) === 'cashfree')
  if (onAutoPay) throw new LifetimeCurrentPlanError(String(onAutoPay.id), 'cashfree')
  for (const plan of currentPlans) {
    await client.query(
      `update public.account_subscriptions
       set status = 'cancelled', current_period_ends_at = $2::timestamptz, cancel_at_period_end = false, updated_at = now()
       where id = $1::uuid`,
      [plan.id, now],
    )
    await audit(client, input.actor ?? { type: 'system' }, order, 'previous_plan_ended', {
      fromStatus: order.status,
      details: { accessId: String(plan.id), billingProvider: text(plan.billing_provider), previousStatus: text(plan.status) },
    })
  }

  const [access] = await rows(
    client,
    `insert into public.account_subscriptions (
       profile_id, plan_code, status, billing_provider, provider_subscription_id,
       current_period_started_at, current_period_ends_at, cancel_at_period_end
     )
     values ($1::uuid, '${FOUNDING_MEMBER_PLAN_CODE}', 'active', '${LIFETIME_BILLING_PROVIDER}', $2::text, $3::timestamptz, null, false)
     returning id`,
    [order.profileId, order.providerOrderId, now],
  )
  const accessId = String(access!.id)
  const [row] = await rows(
    client,
    `update public.lifetime_plan_orders set account_subscription_id = $2::uuid, access_granted_at = $3::timestamptz, updated_at = now()
     where id = $1::uuid returning *`,
    [order.id, accessId, now],
  )
  const updated = mapLifetimeOrder(row!)
  await audit(client, input.actor ?? { type: 'system' }, updated, 'access_granted', { fromStatus: order.status, details: { accessId } })
  return { order: updated, accessId, created: true }
}

async function revokeAccessLocked(client: Client, order: LifetimeOrder, now: Date, actor: LifetimeActor, why: string) {
  if (!order.accountSubscriptionId || !order.profileId) return
  await lockMemberBilling(client, order.profileId)
  await client.query(
    `update public.account_subscriptions
     set status = 'cancelled', current_period_ends_at = $2::timestamptz, cancel_at_period_end = false, updated_at = now()
     where id = $1::uuid and billing_provider = '${LIFETIME_BILLING_PROVIDER}' and status in ${CURRENT_STATUSES_SQL}`,
    [order.accountSubscriptionId, now.toISOString()],
  )
  await client.query(
    `update public.lifetime_plan_orders set access_revoked_at = $2::timestamptz, updated_at = now() where id = $1::uuid`,
    [order.id, now.toISOString()],
  )
  await audit(client, actor, order, 'access_revoked', { fromStatus: order.status, details: { accessId: order.accountSubscriptionId, why } })
}

/** Ends lifetime access granted for this order (status 'cancelled', ending now). Revoking twice changes nothing. */
export async function revokeLifetimeAccess(client: Client, input: { orderId: string; now: Date; actor?: LifetimeActor; why?: string }) {
  await lockOffer(client)
  const order = await lockOrder(client, input.orderId)
  if (!order.accountSubscriptionId || order.accessRevokedAt) return { order, changed: false }
  await revokeAccessLocked(client, order, input.now, input.actor ?? { type: 'system' }, input.why ?? 'revoked')
  return { order: await lockOrder(client, order.id), changed: true }
}

/** The order with this id, or null. No lock. */
export async function findLifetimeOrderById(client: Client, orderId: string) {
  const [row] = await rows(client, `select * from public.lifetime_plan_orders where id = $1::uuid`, [orderId])
  return row ? mapLifetimeOrder(row) : null
}

/** The order with this Cashfree order id ("pln_…"), or null. No lock. */
export async function findLifetimeOrderByProviderOrderId(client: Client, providerOrderId: string) {
  const [row] = await rows(client, `select * from public.lifetime_plan_orders where provider_order_id = $1::text`, [providerOrderId])
  return row ? mapLifetimeOrder(row) : null
}

/** The member's own order, by our id or the Cashfree order id; null for anyone else's. No lock. */
export async function findLifetimeOrderForProfile(client: Client, input: { profileId: string; orderId?: string; providerOrderId?: string }) {
  const [row] = input.orderId
    ? await rows(client, `select * from public.lifetime_plan_orders where id = $1::uuid and profile_id = $2::uuid`, [input.orderId, input.profileId])
    : await rows(client, `select * from public.lifetime_plan_orders where provider_order_id = $1::text and profile_id = $2::uuid`, [input.providerOrderId ?? '', input.profileId])
  return row ? mapLifetimeOrder(row) : null
}

/** Stores Cashfree's payment session, so a second click reopens the same checkout. Only on an open order. */
export async function attachLifetimeProviderSession(client: Client, input: { orderId: string; providerSessionId: string | null }) {
  const [row] = await rows(
    client,
    `update public.lifetime_plan_orders set provider_session_id = $2::text, updated_at = now()
     where id = $1::uuid and status = 'created'
     returning *`,
    [input.orderId, input.providerSessionId ? input.providerSessionId.slice(0, 1000) : null],
  )
  return row ? mapLifetimeOrder(row) : null
}

/**
 * A payment attempt failed or the member left Cashfree's page. The order stays open (Cashfree lets them try again on
 * the same order) and keeps its place until the hold runs out; only the reason is kept.
 */
export async function recordLifetimeAttemptFailure(client: Client, input: { orderId: string; reason: string; dropped: boolean }) {
  const current = await lockOrder(client, input.orderId)
  if (current.status !== 'created') return { order: current, changed: false }
  const [row] = await rows(
    client,
    `update public.lifetime_plan_orders set failure_reason = $2::text, updated_at = now() where id = $1::uuid returning *`,
    [current.id, (input.dropped ? 'checkout_dropped' : input.reason || 'payment_failed').slice(0, 500)],
  )
  const order = mapLifetimeOrder(row!)
  await audit(client, { type: 'provider' }, order, 'payment_attempt_failed', { fromStatus: current.status, details: { dropped: input.dropped } })
  return { order, changed: true }
}

export type LifetimeRefundRefusal = 'not_paid' | 'refund_in_progress' | 'already_refunded' | 'window_closed' | 'not_owner' | 'too_many_attempts'

export class LifetimeRefundRefusedError extends Error {
  constructor(readonly reason: LifetimeRefundRefusal) {
    super(`lifetime_refund_${reason}`)
    this.name = 'LifetimeRefundRefusedError'
  }
}

/** True while a member may still ask for their own full refund: within FOUNDING_MEMBER_REFUND_DAYS of the payment. */
export function lifetimeRefundWindowOpen(order: Pick<LifetimeOrder, 'paidAt'>, now: Date) {
  if (!order.paidAt) return false
  return now.getTime() - new Date(order.paidAt).getTime() <= FOUNDING_MEMBER_REFUND_DAYS * 24 * 60 * 60_000
}

/**
 * Marks a full refund as requested before Cashfree is asked (so a double click can never refund twice) and returns the
 * attempt number for the refund id. A member may ask only for their own order, only within the refund window, and
 * only for a payment that is being kept; an admin or the system (a payment that must be returned) at any time.
 */
export async function requestLifetimeRefund(client: Client, input: {
  orderId: string
  actor: LifetimeActor
  reason: string
  now: Date
  /** Set for a member's own request: the window and ownership are checked. */
  memberProfileId?: string | null
}) {
  const current = await lockOrder(client, input.orderId)
  if (current.status === 'refunded') throw new LifetimeRefundRefusedError('already_refunded')
  if (current.status !== 'paid' || !current.providerPaymentId || !current.paidAmountMinor) throw new LifetimeRefundRefusedError('not_paid')
  if (current.refundStatus === 'requested' || current.refundStatus === 'pending' || current.refundStatus === 'processed') throw new LifetimeRefundRefusedError('refund_in_progress')
  if (input.memberProfileId !== undefined && input.memberProfileId !== null) {
    if (current.profileId !== input.memberProfileId) throw new LifetimeRefundRefusedError('not_owner')
    if (!lifetimeRefundWindowOpen(current, input.now)) throw new LifetimeRefundRefusedError('window_closed')
  }
  const [counted] = await rows(client, `select refund_attempts from public.lifetime_plan_orders where id = $1::uuid`, [current.id])
  const attempt = Number(counted?.refund_attempts ?? 0) + 1
  if (attempt > 20) throw new LifetimeRefundRefusedError('too_many_attempts')
  const [row] = await rows(
    client,
    `update public.lifetime_plan_orders
     set refund_status = 'requested', refund_attempts = $2::int, refund_requested_at = $3::timestamptz,
         refund_requested_by = $4::uuid, refund_reason = $5::text, updated_at = now()
     where id = $1::uuid
     returning *`,
    [current.id, attempt, input.now.toISOString(), input.actor.profileId ?? null, input.reason.slice(0, 200)],
  )
  const order = mapLifetimeOrder(row!)
  await audit(client, input.actor, order, 'refund_requested', { fromStatus: current.status, details: { attempt, reason: input.reason.slice(0, 200) } })
  return { order, attempt, amountMinor: current.paidAmountMinor }
}

/** Cashfree answered a refund with pending (it finishes later, by webhook) or failed (an admin can try again). */
export async function recordLifetimeRefundResult(client: Client, input: {
  orderId: string
  status: 'pending' | 'failed'
  providerRefundId?: string | null
  reason?: string | null
  actor?: LifetimeActor
}) {
  const current = await lockOrder(client, input.orderId)
  if (current.status !== 'paid' || current.refundStatus === 'processed') return { order: current, changed: false }
  const [row] = await rows(
    client,
    `update public.lifetime_plan_orders
     set refund_status = $2::text, provider_refund_id = coalesce($3::text, provider_refund_id), updated_at = now()
     where id = $1::uuid
     returning *`,
    [current.id, input.status, input.providerRefundId ?? null],
  )
  const order = mapLifetimeOrder(row!)
  await audit(client, input.actor ?? { type: 'provider' }, order, input.status === 'failed' ? 'refund_failed' : 'refund_pending', {
    fromStatus: current.status,
    details: input.reason ? { reason: input.reason.slice(0, 200) } : {},
  })
  return { order, changed: true }
}

/**
 * A second successful payment on an order that was already paid (Cashfree normally allows only one). It is not kept or
 * refunded automatically: the audit row and the log line tell an admin to return it from Cashfree's dashboard.
 */
export async function recordLifetimeSecondPayment(client: Client, input: { orderId: string; providerPaymentId: string; amountMinor: number | null }) {
  const current = await lockOrder(client, input.orderId)
  await audit(client, { type: 'provider' }, current, 'second_payment_received', {
    fromStatus: current.status,
    details: { providerPaymentId: input.providerPaymentId, amountMinor: input.amountMinor },
  })
  return current
}

/** Is migration 0118 applied (lifetime_plan_orders exists)? The code may run before it. */
export async function lifetimeOrdersReady(client: Client) {
  const [ready] = await rows(client, `select to_regclass('public.lifetime_plan_orders') is not null as ready`)
  return ready?.ready === true
}

/**
 * Founding Member review (owner, 1 Jan 2027): the member's order that blocks a new Creator Pro auto-pay. 'paid': a paid
 * order (kept, or being returned; a refunded one no longer counts). 'open': an order that may still be paid (its place
 * is held, or its Cashfree checkout has not run out). Else null; null before migration 0118.
 */
export async function foundingOrderBlockingPlanCheckout(
  profileId: string,
  now: Date,
  query: (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]> = (sql, values) => databaseQuery<QueryResultRow>(sql, values),
): Promise<'open' | 'paid' | null> {
  const [ready] = await query(`select to_regclass('public.lifetime_plan_orders') is not null as ready`)
  if (ready?.ready !== true) return null
  const found = await query(
    `select status from public.lifetime_plan_orders
     where profile_id = $1::uuid
       and (status = 'paid'
         or (status = 'created' and (seat_held_until > $2::timestamptz or created_at > $2::timestamptz - ($3::int * interval '1 minute'))))
     order by (status = 'paid') desc
     limit 1`,
    [profileId, now.toISOString(), GATEWAY_ORDER_LIFETIME_MINUTES],
  )
  const status = found[0]?.status
  return status === 'paid' ? 'paid' : status === 'created' ? 'open' : null
}

/**
 * Founding Member review (owner, 1 Jan 2027): paid orders being kept whose lifetime access has still not started more
 * than `olderThanMinutes` after the payment, for Admin › Billing › "Needs attention". Empty before migration 0118.
 */
export async function listLifetimeOrdersWaitingTooLong(client: Client, input: { now: Date; olderThanMinutes: number; limit?: number }) {
  if (!(await lifetimeOrdersReady(client))) return []
  const found = await rows(
    client,
    `select o.*, coalesce(profile.full_name, 'Unknown') as buyer_name
     from public.lifetime_plan_orders o
     left join public.profiles profile on profile.id = o.profile_id
     where o.status = 'paid' and o.refund_due_reason is null and o.access_granted_at is null and o.profile_id is not null
       and (o.refund_status is null or o.refund_status = 'failed')
       and o.paid_at < $1::timestamptz - ($2::int * interval '1 minute')
     order by o.paid_at asc
     limit $3::int`,
    [input.now.toISOString(), input.olderThanMinutes, input.limit ?? 100],
  )
  return found.map((row) => ({ order: mapLifetimeOrder(row), buyerName: String(row.buyer_name) }))
}

/** Paid orders being kept whose lifetime access has not started yet (a Cashfree auto-pay could not be stopped). */
export async function listLifetimeOrdersAwaitingAccess(client: Client, limit = 25) {
  const found = await rows(
    client,
    `select * from public.lifetime_plan_orders
     where status = 'paid' and refund_due_reason is null and access_granted_at is null and profile_id is not null
       and (refund_status is null or refund_status = 'failed')
     order by paid_at asc
     limit $1::int`,
    [Math.max(1, Math.min(100, Math.trunc(limit)))],
  )
  return found.map(mapLifetimeOrder)
}

/** The buyer's own kept order, as Plan & billing shows it. */
export type FoundingMemberOwnOrder = {
  id: string
  paidAt: string
  accessStarted: boolean
  /** True while the member may still ask for their own full refund (within the window, none in progress). */
  refundable: boolean
  refundUntil: string
  refundStatus: string | null
  invoiceId: string | null
}

/**
 * What the Founding Member card shows (pricing page and Plan & billing):
 * - hidden: the switch is off, there is no end date or it has passed (and the viewer bought nothing);
 * - open / sold_out: the real places left out of the limit;
 * - member: the viewer has the plan or a kept paid order (shown even after the offer closes, with refund and invoice).
 */
export type FoundingCardState =
  | { visible: false }
  | { visible: true; status: 'open' | 'sold_out'; seatLimit: number; seatsLeft: number; endsAt: string }
  | { visible: true; status: 'member'; seatLimit: number; seatsLeft: number; endsAt: string | null; order: FoundingMemberOwnOrder | null }

export async function readFoundingCard(client: Client, input: { profileId: string | null; now: Date }): Promise<FoundingCardState> {
  const settings = await readFoundingSettings(client)
  const seatsTaken = await countSeatsTaken(client, input.now)
  const seatsLeft = Math.max(0, settings.seatLimit - seatsTaken)
  if (input.profileId && (await hasPlanOrPaidOrder(client, input.profileId, input.now))) {
    const [row] = await rows(
      client,
      `select o.*, (select invoice.id from public.tax_invoices invoice where invoice.lifetime_order_id = o.id) as invoice_id
       from public.lifetime_plan_orders o
       where o.profile_id = $1::uuid and o.status = 'paid' and o.refund_due_reason is null
       order by o.paid_at desc
       limit 1`,
      [input.profileId],
    )
    const order = row ? mapLifetimeOrder(row) : null
    return {
      visible: true,
      status: 'member',
      seatLimit: settings.seatLimit,
      seatsLeft,
      endsAt: settings.endsAt,
      order: order && order.paidAt
        ? {
            id: order.id,
            paidAt: order.paidAt,
            accessStarted: Boolean(order.accessGrantedAt && !order.accessRevokedAt),
            refundable: lifetimeRefundWindowOpen(order, input.now) && (order.refundStatus === null || order.refundStatus === 'failed'),
            refundUntil: new Date(new Date(order.paidAt).getTime() + FOUNDING_MEMBER_REFUND_DAYS * 24 * 60 * 60_000).toISOString(),
            refundStatus: order.refundStatus,
            invoiceId: text(row!.invoice_id),
          }
        : null,
    }
  }
  if (!settings.enabled || !settings.endsAt) return { visible: false }
  if (input.now.getTime() >= new Date(settings.endsAt).getTime()) return { visible: false }
  return { visible: true, status: seatsLeft > 0 ? 'open' : 'sold_out', seatLimit: settings.seatLimit, seatsLeft, endsAt: settings.endsAt }
}

/** Admin › Billing › Founding Members: one row per order that was paid (kept, returned or refunded), newest first. */
export type FoundingAdminOrder = LifetimeOrder & { buyerName: string | null; buyerSlug: string | null; invoiceNumber: string | null; secondPayment: boolean }

export async function listFoundingOrdersForAdmin(client: Client, limit = 200): Promise<FoundingAdminOrder[]> {
  const found = await rows(
    client,
    `select o.*, profile.full_name as buyer_name, profile.slug as buyer_slug,
            (select invoice.invoice_number from public.tax_invoices invoice where invoice.lifetime_order_id = o.id) as invoice_number,
            exists (
              select 1 from public.payment_audit_events event
              where event.subject_type = 'lifetime_plan_order' and event.subject_id = o.id::text and event.action = 'second_payment_received'
            ) as second_payment
     from public.lifetime_plan_orders o
     left join public.profiles profile on profile.id = o.profile_id
     where o.status in ('paid', 'refunded')
     order by o.paid_at desc nulls last
     limit $1::int`,
    [Math.max(1, Math.min(500, Math.trunc(limit)))],
  )
  return found.map((row) => ({
    ...mapLifetimeOrder(row),
    buyerName: text(row.buyer_name),
    buyerSlug: text(row.buyer_slug),
    invoiceNumber: text(row.invoice_number),
    secondPayment: row.second_payment === true,
  }))
}

/** The settings for pages: the default (off) when they cannot be read or migration 0118 has not run. */
export async function loadFoundingSettings(query: (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]> = (sql, values) => databaseQuery<QueryResultRow>(sql, values)): Promise<FoundingMemberPlanSetting> {
  try {
    const [row] = await query(
      `select (select value from public.site_settings where key = 'founding_member_plan') as setting,
              to_regclass('public.lifetime_plan_orders') is not null as ready`,
    )
    if (row?.ready !== true) return SITE_SETTING_DEFAULTS.founding_member_plan
    return parseSiteSetting('founding_member_plan', row.setting === null || row.setting === undefined ? undefined : storedSetting(row.setting))
  } catch (error) {
    console.warn('[founding_member_settings_unreadable]', { code: (error as { code?: string } | null)?.code ?? null })
    return SITE_SETTING_DEFAULTS.founding_member_plan
  }
}

type Transaction = <T>(work: (client: Client) => Promise<T>) => Promise<T>

/**
 * The same steps, each in its own transaction, for callers that do not already have one. The webhook (PR 2) calls the
 * functions above with its own transaction instead, so the payment, the order and the invoice commit together.
 */
export function createFoundingMemberRepository(input: { transaction?: Transaction } = {}) {
  const transaction: Transaction = input.transaction ?? ((work) => databaseTransaction((client) => work(client)))
  return {
    settings: () => transaction((client) => readFoundingSettings(client)),
    /** The offer for a member or visitor; 'unavailable' when it cannot be read, so a failure never opens it. */
    offer: async (profileId: string | null, now: Date): Promise<FoundingOfferState> => {
      try {
        return await transaction(async (client) => {
          const [ready] = await rows(client, `select to_regclass('public.lifetime_plan_orders') is not null as ready`)
          if (ready?.ready !== true) return { open: false, reason: 'unavailable' } as const
          return readFoundingOffer(client, { profileId, now })
        })
      } catch (error) {
        console.warn('[founding_member_offer_unreadable]', { code: (error as { code?: string } | null)?.code ?? null })
        return { open: false, reason: 'unavailable' }
      }
    },
    /** The card for a member or visitor; hidden when it cannot be read (or before 0118), so a failure never sells. */
    card: async (profileId: string | null, now: Date): Promise<FoundingCardState> => {
      try {
        return await transaction(async (client) => {
          const [ready] = await rows(client, `select to_regclass('public.lifetime_plan_orders') is not null as ready`)
          if (ready?.ready !== true) return { visible: false } as const
          return readFoundingCard(client, { profileId, now })
        })
      } catch (error) {
        console.warn('[founding_member_card_unreadable]', { code: (error as { code?: string } | null)?.code ?? null })
        return { visible: false }
      }
    },
    adminOrders: (limit?: number) => transaction((client) => listFoundingOrdersForAdmin(client, limit)),
    isLifetimeMember: (profileId: string, now: Date) => transaction((client) => isLifetimeMember(client, profileId, now)),
    createOrder: (order: CreateLifetimeOrderInput) => transaction((client) => createLifetimeOrder(client, order)),
    releaseHold: (release: Parameters<typeof releaseLifetimeHold>[1]) => transaction((client) => releaseLifetimeHold(client, release)),
    markPaid: (payment: Parameters<typeof markLifetimeOrderPaid>[1]) => transaction((client) => markLifetimeOrderPaid(client, payment)),
    markRefunded: (refund: Parameters<typeof markLifetimeOrderRefunded>[1]) => transaction((client) => markLifetimeOrderRefunded(client, refund)),
    grantAccess: (grant: Parameters<typeof grantLifetimeAccess>[1]) => transaction((client) => grantLifetimeAccess(client, grant)),
    revokeAccess: (revoke: Parameters<typeof revokeLifetimeAccess>[1]) => transaction((client) => revokeLifetimeAccess(client, revoke)),
  }
}
