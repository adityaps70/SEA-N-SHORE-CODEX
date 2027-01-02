import { FOUNDING_MEMBER_REFUND_DAYS } from './founding-member'

/**
 * The terms a buyer accepts before paying for the Founding Member plan. Each order stores the version it was bought
 * under (lifetime_plan_orders.terms_version), and checkout refuses a version that is not the current one, so the
 * stored version is always the text the buyer saw.
 *
 * Approved by the owner (1 Jan 2027): the v2 wording below, as it is, is the final text (version 2027-01-v1), so the
 * "Draft wording" note is off. Any later change to the points raises the version in the same change.
 *
 * Decided by the owner (29 Dec 2026), kept in the final wording: time left on a monthly or yearly Creator Pro plan (or
 * a trial) that ends when the Founding Member plan starts is NOT refunded (point 3). The service refunds nothing for it.
 * Owner (29 Dec 2026): that earlier plan does not come back after a Founding Member refund (point 4).
 */
export const FOUNDING_MEMBER_TERMS_DRAFT = false
export const FOUNDING_MEMBER_TERMS_VERSION = '2027-01-v1'

export const FOUNDING_MEMBER_TERMS_TITLE = 'Founding Member terms'

export const FOUNDING_MEMBER_TERMS: readonly string[] = [
  'You pay ₹50,000 once, GST included. There are no renewals and no further charges for this plan.',
  'Lifetime means Creator Pro for as long as your Sea N Shore account stays open and Sea N Shore offers Creator Pro. It is for your account only and cannot be transferred, sold or shared.',
  'If you already pay for Creator Pro monthly or yearly, or are on a trial, that plan and its auto-pay stop when the Founding Member plan starts. Time left on it is not refunded.',
  `You can ask for a full refund within ${FOUNDING_MEMBER_REFUND_DAYS} days of paying, from Plan & billing. After ${FOUNDING_MEMBER_REFUND_DAYS} days there is no refund. A refund ends the plan and the Founding Member badge. If you had another Creator Pro plan before, it does not come back after a refund. You can subscribe again.`,
  'The Founding Member badge shows next to your name while you hold the plan. You can hide it at any time.',
]

export const FOUNDING_MEMBER_TERMS_ACCEPT_LABEL = 'I have read and accept the Founding Member terms, including what lifetime means and the refund rule.'
