import type { FoundingMemberPlanSetting } from '@/features/site-settings/schemas'
import { gstBreakup } from '@/features/tax/gst'

/**
 * Founding Member, Lifetime (owner, Dec 2026): a one-time Creator Pro plan for Rs 50,000 including GST, sold on the
 * website only, to at most `seatLimit` members (50) until `endsAt`, while the admin switch (site setting
 * 'founding_member_plan') is on. Pure rules here; the database side is founding-member-repository.ts (migration 0118).
 *
 * - Access is an account_subscriptions Creator Pro row with billing_provider LIFETIME_BILLING_PROVIDER and no end date.
 * - A place is taken by a paid order that is honoured (no refund due) or by an open order whose seat hold has not run
 *   out. A refunded order gives its place back.
 * - Existing plans, trials, prices and coupons are not touched by any of this.
 */

/** The price in paise, GST included (owner: "Rs 50,000 includes GST"). Coupons never apply. */
export const FOUNDING_MEMBER_PRICE_MINOR = 5_000_000
export const FOUNDING_MEMBER_CURRENCY = 'INR' as const
export const FOUNDING_MEMBER_OFFER_CODE = 'founding_member' as const
export const FOUNDING_MEMBER_PLAN_CODE = 'creator_pro' as const

/** billing_provider of the account_subscriptions row that gives lifetime access (no end date). */
export const LIFETIME_BILLING_PROVIDER = 'lifetime'

/** How long an open checkout holds its place. The Cashfree order expires at the same moment (PR 2). */
export const FOUNDING_MEMBER_SEAT_HOLD_MINUTES = 30

/** The refund window, counted from the payment (PR 3 uses it; the terms say it before payment). */
export const FOUNDING_MEMBER_REFUND_DAYS = 7

export const LIFETIME_ORDER_STATUSES = ['created', 'paid', 'failed', 'cancelled', 'expired', 'refunded'] as const
export type LifetimeOrderStatus = (typeof LIFETIME_ORDER_STATUSES)[number]

/** Ways an open order ends without a payment. Each gives its place back at once. */
export type LifetimeHoldRelease = 'failed' | 'cancelled' | 'expired'

/** Why a payment must be returned in full automatically. Such an order never takes a place. */
export const LIFETIME_REFUND_DUE_REASONS = ['already_member', 'wrong_amount', 'over_limit', 'account_closed'] as const
export type LifetimeRefundDueReason = (typeof LIFETIME_REFUND_DUE_REASONS)[number]

/**
 * Why the offer is closed for this member:
 * - switched_off: the admin switch is off (the default);
 * - no_end_date: no end date is set (the settings refuse switching on without one; kept as a second guard);
 * - ended: the end date has passed;
 * - sold_out: every place is paid for or held;
 * - already_member: the member already has the plan (or a paid order for it);
 * - unavailable: the settings or the orders could not be read (or migration 0118 has not run).
 */
export type FoundingOfferClosedReason = 'switched_off' | 'no_end_date' | 'ended' | 'sold_out' | 'already_member' | 'unavailable'

export type FoundingOfferState =
  | { open: true; seatLimit: number; seatsTaken: number; seatsLeft: number; endsAt: string }
  | { open: false; reason: FoundingOfferClosedReason }

export class FoundingOfferClosedError extends Error {
  constructor(readonly reason: FoundingOfferClosedReason) {
    super(`founding_offer_${reason}`)
    this.name = 'FoundingOfferClosedError'
  }
}

/**
 * Is the offer open for this member at `now`? Pure. The order of the checks is the order of the reasons a member is
 * told: the switch first, so nothing about places or dates is ever said while it is off.
 */
export function foundingOfferState(input: {
  settings: FoundingMemberPlanSetting
  now: Date
  /** Places taken: honoured paid orders plus open orders whose hold has not run out. */
  seatsTaken: number
  alreadyMember: boolean
}): FoundingOfferState {
  const { settings } = input
  if (!settings.enabled) return { open: false, reason: 'switched_off' }
  if (!settings.endsAt) return { open: false, reason: 'no_end_date' }
  const endsAt = new Date(settings.endsAt)
  if (!Number.isFinite(endsAt.getTime()) || input.now.getTime() >= endsAt.getTime()) return { open: false, reason: 'ended' }
  if (input.alreadyMember) return { open: false, reason: 'already_member' }
  const seatsTaken = Math.max(0, Math.trunc(input.seatsTaken))
  if (seatsTaken >= settings.seatLimit) return { open: false, reason: 'sold_out' }
  return { open: true, seatLimit: settings.seatLimit, seatsTaken, seatsLeft: settings.seatLimit - seatsTaken, endsAt: endsAt.toISOString() }
}

/**
 * The GST inside the price, as stored on the order: taxable value = price / 1.18 (half-up to the paisa) and the rest is
 * GST, so the two always add up to the price. The same for an intra-state (CGST + SGST) and an inter-state (IGST)
 * supply; the invoice splits it by the billing state when it is issued.
 */
export function foundingMemberGstSplit(amountMinor = FOUNDING_MEMBER_PRICE_MINOR) {
  const breakup = gstBreakup(amountMinor, 'inter_state')
  return { amountMinor, rateBasisPoints: breakup.rateBasisPoints, taxableMinor: breakup.taxableMinor, gstMinor: breakup.igstMinor }
}

/** When a seat hold that starts at `now` runs out. */
export function seatHoldEndsAt(now: Date) {
  return new Date(now.getTime() + FOUNDING_MEMBER_SEAT_HOLD_MINUTES * 60_000)
}
