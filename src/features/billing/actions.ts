'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { getAccessContext } from '@/features/access/server'
import { canUsePlatformAdminAuthority } from '@/features/admin/mfa-gate'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { PHONE_INVALID_MESSAGE, PHONE_REJECTED_MESSAGE } from '@/features/payments/checkout-types'
import { formatMoney } from '@/features/payments/currency'
import { canBuyCreatorPro, canManageOrganizationBilling, organizationIsVerified } from './billing-access'
import { closedOrganizationMembership } from '@/features/access/policy'
import { formatBillingDate } from './billing-view'
import {
  AUTOPAY_UNAVAILABLE_MESSAGE,
  BILLING_NOT_CONFIGURED_MESSAGE,
  CONTACT_REQUIRED_MESSAGE,
  EMAIL_INVALID_MESSAGE,
  checkoutStateCopy,
  earlierPaymentWentThroughCopy,
  type CancelAutoRenewResult,
  type CheckPlanCheckoutResult,
  type FirstChargeNotice,
  type PreviewPlanCouponResult,
  type ReopenPlanCheckoutResult,
  type RestartPlanCheckoutResult,
  type PlanCheckoutState,
  type PlanCheckoutTarget,
  type StartPlanCheckoutResult,
  type TrialCheckoutDates,
} from './checkout-messages'
import {
  ALL_BILLING_INTERVALS,
  INTERVAL_LABELS,
  PLAN_LABELS,
  TEST_BILLING_INTERVAL,
  TRIAL_MONTHS,
  pastTrialCancelBy,
  trialCancelBy,
  type BillingInterval,
  type BillingSubject,
  type PaidPlanCode,
} from './plans'
import { cancelledMandateTrialLine, outsideIndiaTrialNote } from './trial-copy'
import { trialService } from './trial-service'
import { TrialNotAvailableError } from './trials'
import { billingRepository } from './repository'
import { subscriptionRepository } from './subscription-repository'
import { chargeAmountForCycle, couponPriceLine, couponRefusalMessage, hasStoredDiscount } from './plan-coupons'
import {
  AlreadySubscribedError,
  FoundingMemberOrderOpenError,
  PlanChangeNotNowError,
  BillingGatewayError,
  CouponRefusedError,
  BillingNotConfiguredError,
  billingPaths,
  ContactDetailsRequiredError,
  NothingToCancelError,
  PlanPriceUnavailableError,
  subscriptionService,
} from './subscription-service'
import { isSetAsideForEarlierPayment, type CheckoutRecord } from './subscription-types'

const targetSchema = z.union([
  z.object({ kind: z.literal('personal') }),
  z.object({ kind: z.literal('organization'), companyId: z.string().uuid() }),
])

const startSchema = z.object({
  target: targetSchema,
  interval: z.enum(ALL_BILLING_INTERVALS),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().max(120).optional(),
  couponCode: z.string().trim().max(40).optional(),
  /** Auto-pay free trials: start the subject's one-month free trial with this mandate. */
  trial: z.boolean().optional(),
  /** Owner (31 Dec): "Use a different payment method" on the member's current plan (same plan, new mandate). */
  paymentMethodChange: z.boolean().optional(),
})

type Authorized = { user: Awaited<ReturnType<typeof requireAwsUser>>; subject: BillingSubject; label: string | null }

class BillingForbiddenError extends Error {
  constructor(readonly userMessage: string) {
    super('billing_forbidden')
    this.name = 'BillingForbiddenError'
  }
}

/** Server-side authorization for every billing action: never trust the page. */
async function authorize(target: PlanCheckoutTarget, purpose: 'buy' | 'manage'): Promise<Authorized> {
  const user = await requireAwsUser()
  const access = await getAccessContext(user.id)
  if (target.kind === 'personal') {
    if (!canBuyCreatorPro(access)) throw new BillingForbiddenError('Your account can’t change plans right now. Contact the Sea N Shore team for help.')
    return { user, subject: { kind: 'profile', profileId: user.id }, label: null }
  }
  // Organization closure (0116): a closed organization's plan can't be bought or changed (its records stay readable).
  if (closedOrganizationMembership(access, target.companyId)) {
    throw new BillingForbiddenError('This organization has been closed, so its plan can’t be bought or changed.')
  }
  if (!canManageOrganizationBilling(access, target.companyId)) {
    throw new BillingForbiddenError('Only the organization’s owner or an administrator can manage its plan.')
  }
  if (purpose === 'buy' && !organizationIsVerified(access, target.companyId)) {
    throw new BillingForbiddenError('Organization Pro can be bought once your organization is verified by the Sea N Shore team, because its features only work for verified organizations.')
  }
  const organization = purpose === 'buy' ? await billingRepository.getOrganizationBillingOverview(target.companyId).catch(() => null) : null
  return { user, subject: { kind: 'company', companyId: target.companyId }, label: organization?.company.name ?? null }
}

function sameSubject(checkout: CheckoutRecord, subject: BillingSubject) {
  if (checkout.subject.kind !== subject.kind) return false
  return checkout.subject.kind === 'profile'
    ? subject.kind === 'profile' && checkout.subject.profileId === subject.profileId
    : subject.kind === 'company' && checkout.subject.companyId === subject.companyId
}

/**
 * The scheduled first charge of a mandate (the ₹1 authorization case), or null when it is charged on approval. Plan
 * coupons, Part B: a coupon checkout charged by Sea N Shore always starts with the ₹1 authorization, and its first
 * payment is the discounted price.
 */
function firstChargeOf(checkout: { amountMinor: number; interval: BillingInterval; startsAt: string | null; chargeMode?: 'auto' | 'merchant'; couponAmountMinor?: number | null; couponPayments?: number | null; firstChargeAt?: string | null }): FirstChargeNotice | null {
  const on = formatBillingDate(checkout.startsAt)
  const limit = { limitLabel: formatMoney(checkout.amountMinor, 'INR'), per: INTERVAL_LABELS[checkout.interval].per }
  if (checkout.chargeMode === 'merchant') {
    return hasStoredDiscount(checkout)
      ? { amountLabel: formatMoney(chargeAmountForCycle(checkout, 1), 'INR'), on, discounted: true, discountPayments: checkout.couponPayments, ...limit }
      : { amountLabel: formatMoney(chargeAmountForCycle(checkout, 1), 'INR'), on, discounted: false, ...limit }
  }
  if (on) return { amountLabel: formatMoney(checkout.amountMinor, 'INR'), on, ...limit }
  // Owner (31 Dec): a plain purchase: "Your first payment of ₹999 will be taken on or after 2 Jan 2027."
  const plain = formatBillingDate(checkout.firstChargeAt)
  return plain ? { amountLabel: formatMoney(checkout.amountMinor, 'INR'), on: plain, onOrAfter: true, ...limit } : null
}

/**
 * Owner (31 Dec): the first charge date sent to Cashfree for a plain purchase that is not approved yet: its
 * next_charge_at, which only such a checkout has before approval (every other one gets it when Cashfree approves).
 */
function plainFirstChargeOf(checkout: CheckoutRecord | null) {
  if (!checkout || checkout.chargeMode === 'merchant' || checkout.startsAt || checkout.trialUntil || checkout.couponFreeUntil) return null
  return checkout.status === 'created' || checkout.status === 'pending_approval' ? checkout.nextChargeAt : null
}

/**
 * Owner (2 Dec): an admin-only test price (the daily interval) is for signed-in platform administrators only (with the
 * admin MFA rule, Round 15), checked here on the server for every checkout and preview, whatever the browser sent.
 * Members get the normal prices only.
 */
async function mayUseAdminTestPrice(userId: string, interval: BillingInterval) {
  return interval === TEST_BILLING_INTERVAL ? canUsePlatformAdminAuthority(userId) : false
}

/**
 * Auto-pay free trials (PR 4): why a trial checkout was refused, in plain words. The server decides (trialOffer); the
 * page then refreshes to show the current offer.
 */
function trialRefusalMessage(code: TrialNotAvailableError['code'], plan: PaidPlanCode) {
  switch (code) {
    case 'already_used':
      return plan === 'organization_pro'
        ? 'This organization has already used its free trial, so it can’t start another. You can still choose a paid plan.'
        : 'You have already used your free trial, so you can’t start another. You can still choose a paid plan.'
    case 'plan_current':
      return 'A plan is already active here, so there is nothing to try for free.'
    case 'outside_india':
      return `${outsideIndiaTrialNote(plan)} You can still choose a paid plan.`
    case 'mandate_not_offered':
      return 'The free trial with auto-pay isn’t open yet. Refresh the page to see the current offer.'
    default:
      return 'This free trial can’t be started here any more. Refresh the page to see the current offer.'
  }
}

/** The dates a trial checkout fixed, formatted: its end, the first payment and the cancel-by day. */
function trialDates(trialUntil: string | null | undefined, firstChargeAt: string | null | undefined): TrialCheckoutDates | null {
  const first = firstChargeAt ?? trialUntil ?? null
  const firstChargeOn = formatBillingDate(first)
  if (!first || !firstChargeOn) return null
  return { trialEndsOn: formatBillingDate(trialUntil), firstChargeOn, cancelBy: formatBillingDate(trialCancelBy(new Date(first)).toISOString()) ?? firstChargeOn }
}

function refresh(subject: BillingSubject) {
  for (const path of billingPaths(subject)) revalidatePath(path)
}

function gatewayMessage(error: BillingGatewayError) {
  if (error.reason === 'subscriptions_unavailable') return AUTOPAY_UNAVAILABLE_MESSAGE
  const detail = error.providerMessage ? ` (${error.providerMessage.replace(/\.$/, '')})` : ''
  return `Our payment partner couldn’t start auto-pay just now${detail}. No money was taken. Please try again in a few minutes.`
}

/**
 * Starts auto-renew for Creator Pro (personal) or Organization Pro (organization owner
 * or administrator). Returns the Cashfree subscription session for the browser SDK.
 *
 * Auto-pay free trials (PR 4): with `trial`, the same checkout starts the subject's free trial (one month, fixed now;
 * the first payment is taken when it ends). The server refuses it unless that trial is offered (trialOffer).
 */
export async function startPlanCheckoutAction(input: {
  target: PlanCheckoutTarget
  interval: BillingInterval
  phone?: string
  email?: string
  couponCode?: string
  trial?: boolean
  paymentMethodChange?: boolean
}): Promise<StartPlanCheckoutResult> {
  const parsed = startSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'Choose monthly, half-yearly or yearly, then try again.' }
  try {
    const { user, subject, label } = await authorize(parsed.data.target, 'buy')
    const started = await subscriptionService.startCheckout({
      subject,
      actor: { id: user.id, email: user.email },
      interval: parsed.data.interval,
      typedPhone: parsed.data.phone || null,
      typedEmail: parsed.data.email || null,
      label,
      couponCode: parsed.data.couponCode || null,
      allowAdminOnlyPrices: await mayUseAdminTestPrice(user.id, parsed.data.interval),
      ...(parsed.data.trial ? { trial: true } : {}),
      ...(parsed.data.paymentMethodChange ? { paymentMethodChange: true } : {}),
    })
    refresh(subject)
    return {
      ok: true,
      checkoutId: started.checkoutId,
      subscriptionSessionId: started.subscriptionSessionId,
      mode: started.mode,
      firstCharge: firstChargeOf(started),
      coupon: started.coupon ? { code: started.coupon.code, label: started.coupon.label } : null,
      ...(started.trialUntil ? { trial: trialDates(started.trialUntil, started.startsAt) } : {}),
    }
  } catch (error) {
    if (error instanceof BillingForbiddenError) return { ok: false, error: error.userMessage }
    if (error instanceof TrialNotAvailableError) {
      return { ok: false, error: trialRefusalMessage(error.code, parsed.data.target.kind === 'personal' ? 'creator_pro' : 'organization_pro'), trialRefused: true }
    }
    if (error instanceof CouponRefusedError) {
      return { ok: false, error: couponRefusalMessage(error.refusal, { planLabel: PLAN_LABELS[parsed.data.target.kind === 'personal' ? 'creator_pro' : 'organization_pro'], interval: parsed.data.interval }), couponRefused: true }
    }
    if (error instanceof BillingNotConfiguredError) return { ok: false, error: BILLING_NOT_CONFIGURED_MESSAGE }
    if (error instanceof PlanPriceUnavailableError) return { ok: false, error: 'This plan isn’t available to buy right now. Please try again later or contact the Sea N Shore team.' }
    if (error instanceof AlreadySubscribedError) {
      return {
        ok: false,
        error: error.code === 'same_plan_renewing'
          ? 'You already have this plan on auto-renew. Nothing new was set up.'
          : 'This plan was given to you by the Sea N Shore team without an end date, so there is nothing to pay for.',
      }
    }
    if (error instanceof PlanChangeNotNowError) return { ok: false, error: PLAN_CHANGE_NOT_NOW_MESSAGES[error.code] }
    if (error instanceof FoundingMemberOrderOpenError) return { ok: false, error: FOUNDING_MEMBER_ORDER_MESSAGES[error.code] }
    if (error instanceof ContactDetailsRequiredError) {
      const message = error.invalid.phone
        ? (parsed.data.phone ? PHONE_INVALID_MESSAGE : PHONE_REJECTED_MESSAGE)
        : error.invalid.email
          ? EMAIL_INVALID_MESSAGE
          : CONTACT_REQUIRED_MESSAGE
      return { ok: false, error: message, needsContact: error.missing }
    }
    if (error instanceof BillingGatewayError) {
      return { ok: false, error: gatewayMessage(error), ...(error.reason === 'subscriptions_unavailable' ? { reason: 'subscriptions_unavailable' as const } : {}) }
    }
    console.error('plan_checkout_start_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'We couldn’t start auto-pay just now. No money was taken. Please try again.' }
  }
}

/** Founding Member review (owner, 1 Jan 2027): no Creator Pro auto-pay while a Founding Member payment is open or paid. */
const FOUNDING_MEMBER_ORDER_MESSAGES = {
  open: 'Your Founding Member payment is still open. Finish it, or wait about 30 minutes for it to close, before setting up Creator Pro. Nothing new was set up.',
  paid: 'You’ve paid for the Founding Member plan, which includes Creator Pro for life, so there is nothing to set up here. If that payment is being refunded, you can set up Creator Pro once the refund is complete. Nothing new was set up.',
} as const

/** Owner (31 Dec): a new auto-pay refused while the current one may still take a payment (never charged twice). */
const PLAN_CHANGE_NOT_NOW_MESSAGES = {
  payment_due: 'Your plan’s next payment is due within 3 days. So that you’re never charged twice, you can make this change once that payment has gone through. Nothing new was set up.',
  payment_in_progress: 'A payment on your current auto-pay is still being processed. So that you’re never charged twice, please try again once it has gone through or failed. Nothing new was set up.',
  payment_unconfirmed: 'We couldn’t check your current auto-pay just now. Nothing new was set up and no money was taken. Please try again in a few minutes.',
} as const

/**
 * Plan coupons (owner 30 Nov): what a code gives, before checkout. Computed by the server exactly as the checkout will,
 * so the price shown is the price charged. Changes nothing.
 */
export async function previewPlanCouponAction(input: { target: PlanCheckoutTarget; interval: BillingInterval; code: string; trial?: boolean }): Promise<PreviewPlanCouponResult> {
  const parsed = z.object({ target: targetSchema, interval: z.enum(ALL_BILLING_INTERVALS), code: z.string().trim().min(1).max(40), trial: z.boolean().optional() }).safeParse(input)
  if (!parsed.success) return { ok: false, error: 'Enter a code, then select Apply.' }
  const planLabel = PLAN_LABELS[parsed.data.target.kind === 'personal' ? 'creator_pro' : 'organization_pro']
  try {
    const { user, subject } = await authorize(parsed.data.target, 'buy')
    const result = await subscriptionService.previewCoupon({
      subject, interval: parsed.data.interval, code: parsed.data.code,
      ...(parsed.data.interval === TEST_BILLING_INTERVAL ? { allowAdminOnlyPrices: await mayUseAdminTestPrice(user.id, parsed.data.interval) } : {}),
      // Auto-pay free trials: on a trial checkout the coupon's free time starts where the trial ends.
      ...(parsed.data.trial ? { trial: true } : {}),
    })
    if (!result.ok) return { ok: false, error: couponRefusalMessage(result.refusal, { planLabel, interval: parsed.data.interval }) }
    const on = formatBillingDate(result.firstChargeAt)
    const discount = result.terms.discount
    const limit = { limitLabel: formatMoney(result.terms.amountMinor, 'INR'), per: INTERVAL_LABELS[parsed.data.interval].per }
    return {
      ok: true,
      code: result.terms.code,
      label: result.terms.label,
      line: couponPriceLine(result.terms, parsed.data.interval, (iso) => formatBillingDate(iso), { startsOn: discount ? on : null }),
      // Part B: the first payment is the discounted price, after approval or on the day a trial / current plan ends.
      firstCharge: discount
        ? { amountLabel: formatMoney(discount.amountMinor, 'INR'), on, discounted: true, discountPayments: discount.payments, ...limit }
        : on ? { amountLabel: formatMoney(result.terms.amountMinor, 'INR'), on, ...limit } : null,
      ...(discount ? { discount: true } : {}),
      ...(parsed.data.trial && result.firstChargeAt ? { trial: trialDates(null, result.firstChargeAt) } : {}),
    }
  } catch (error) {
    if (error instanceof BillingForbiddenError) return { ok: false, error: error.userMessage }
    if (error instanceof TrialNotAvailableError) return { ok: false, error: trialRefusalMessage(error.code, parsed.data.target.kind === 'personal' ? 'creator_pro' : 'organization_pro'), trialRefused: true }
    if (error instanceof AlreadySubscribedError) return { ok: false, error: couponRefusalMessage('not_with_plan_change') }
    if (error instanceof PlanPriceUnavailableError) return { ok: false, error: 'This plan isn’t available to buy right now.' }
    console.error('plan_coupon_preview_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'We couldn’t check the code just now. Please try again.' }
  }
}

export type StartPlanTrialResult = { ok: true; message: string; endsOn: string | null } | { ok: false; error: string }

/**
 * Starts the free trial (Creator Pro for the member, Organization Pro for an organization
 * the member owns or administers). No payment details; one trial per subject, ever.
 */
export async function startPlanTrialAction(input: { target: PlanCheckoutTarget }): Promise<StartPlanTrialResult> {
  const parsed = targetSchema.safeParse(input?.target)
  if (!parsed.success) return { ok: false, error: 'We couldn’t find this plan. Refresh the page and try again.' }
  try {
    const { user, subject } = await authorize(parsed.data, 'buy')
    const { trial } = await trialService.start({ subject, actor: { type: 'member', profileId: user.id } })
    refresh(subject)
    const label = PLAN_LABELS[trial.planCode]
    const endsOn = formatBillingDate(trial.endsAt)
    return {
      ok: true,
      endsOn,
      message: `${label} is on. Your ${TRIAL_MONTHS[trial.planCode]}-month free trial ends on ${endsOn}; nothing is charged before then.`,
    }
  } catch (error) {
    if (error instanceof BillingForbiddenError) return { ok: false, error: error.userMessage }
    if (error instanceof TrialNotAvailableError) {
      return {
        ok: false,
        error: error.code === 'already_used'
          ? 'The free trial can only be used once, and this one has already been used.'
          : error.code === 'plan_current'
            ? 'A plan is already active here, so there is nothing to try for free.'
            : 'This free trial can’t be started here any more. Refresh the page to see the current offer.',
      }
    }
    console.error('plan_trial_start_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'We couldn’t start the free trial just now. Please try again.' }
  }
}

function stateOf(checkout: CheckoutRecord): PlanCheckoutState {
  if (checkout.status === 'active' || checkout.status === 'on_hold') return 'active'
  if (checkout.status === 'pending_approval') return 'pending_approval'
  if (checkout.status === 'failed') return 'failed'
  if (checkout.status === 'created') return 'waiting'
  return 'closed'
}

/**
 * The page asks "is it approved yet?". The server re-reads the mandate from Cashfree
 * (at most every few seconds) and answers from the database — never from the browser.
 */
export async function checkPlanCheckoutAction(checkoutId: string): Promise<CheckPlanCheckoutResult> {
  const id = z.string().uuid().safeParse(checkoutId)
  if (!id.success) return checkoutStateCopy('unknown', { planLabel: 'Your plan' })
  try {
    const existing = await subscriptionRepository.getCheckout(id.data)
    if (!existing) return checkoutStateCopy('unknown', { planLabel: 'Your plan' })
    const target: PlanCheckoutTarget = existing.subject.kind === 'profile'
      ? { kind: 'personal' }
      : { kind: 'organization', companyId: existing.subject.companyId }
    const { subject } = await authorize(target, 'manage')
    if (!sameSubject(existing, subject)) return checkoutStateCopy('unknown', { planLabel: 'Your plan' })
    let checkout = existing
    try {
      checkout = (await subscriptionService.refreshCheckout(existing.id)) ?? existing
    } catch (error) {
      console.error('plan_checkout_check_failed', { message: error instanceof Error ? error.message : null })
      if (existing.status === 'created') return checkoutStateCopy('unknown', { planLabel: PLAN_LABELS[existing.planCode] })
    }
    const state = stateOf(checkout)
    if (state !== 'waiting') refresh(subject)
    if (isSetAsideForEarlierPayment(checkout)) return earlierPaymentWentThroughCopy(PLAN_LABELS[checkout.planCode])
    return checkoutStateCopy(state, {
      planLabel: PLAN_LABELS[checkout.planCode],
      renewsOn: formatBillingDate(checkout.nextChargeAt),
    })
  } catch (error) {
    if (error instanceof BillingForbiddenError) return { state: 'unknown', title: 'You can’t view this plan', message: error.userMessage }
    console.error('plan_checkout_check_failed', { message: error instanceof Error ? error.message : null })
    return checkoutStateCopy('unknown', { planLabel: 'Your plan' })
  }
}

/** The member's (or organization's) own unfinished checkout, checked on the server; null when it is not theirs. */
async function ownCheckout(checkoutId: string, purpose: 'buy' | 'manage') {
  const id = z.string().uuid().safeParse(checkoutId)
  if (!id.success) return null
  const checkout = await subscriptionRepository.getCheckout(id.data)
  if (!checkout) return null
  const target: PlanCheckoutTarget = checkout.subject.kind === 'profile'
    ? { kind: 'personal' }
    : { kind: 'organization', companyId: checkout.subject.companyId }
  const authorized = await authorize(target, purpose)
  return sameSubject(checkout, authorized.subject) ? { checkout, ...authorized } : null
}

/**
 * Owner (30 Nov): "Start again" on an unfinished auto-pay setup. Cancels the old mandate at Cashfree (unless it was
 * approved after all), so the member can start a new checkout without ending up with two.
 */
export async function restartPlanCheckoutAction(checkoutId: string): Promise<RestartPlanCheckoutResult> {
  try {
    const own = await ownCheckout(checkoutId, 'manage')
    if (!own) return { ok: false, error: 'We couldn’t find this setup. Refresh the page and try again.' }
    const result = await subscriptionService.restartCheckout({ checkoutId: own.checkout.id, actorProfileId: own.user.id })
    refresh(own.subject)
    const planLabel = PLAN_LABELS[result.checkout.planCode]
    if (result.outcome === 'active') {
      const copy = checkoutStateCopy('active', { planLabel, renewsOn: formatBillingDate(result.checkout.nextChargeAt) })
      return { ok: true, state: 'active', title: copy.title, message: `You had already approved it, so nothing was cancelled. ${copy.message}` }
    }
    if (result.outcome === 'pending_approval') {
      const copy = checkoutStateCopy('pending_approval', { planLabel })
      return { ok: true, state: 'pending_approval', title: copy.title, message: `Nothing was cancelled. ${copy.message}` }
    }
    return {
      ok: true,
      state: 'restarted',
      title: 'The unfinished setup was cancelled',
      message: 'No money was taken for it. Choose how often to pay below, then approve auto-pay in the new Cashfree window.',
    }
  } catch (error) {
    if (error instanceof BillingForbiddenError) return { ok: false, error: error.userMessage }
    if (error instanceof NothingToCancelError) return { ok: false, error: 'We couldn’t find this setup. Refresh the page and try again.' }
    if (error instanceof BillingNotConfiguredError) return { ok: false, error: BILLING_NOT_CONFIGURED_MESSAGE }
    if (error instanceof BillingGatewayError) {
      return { ok: false, error: 'Our payment partner didn’t confirm that the unfinished setup was cancelled, so nothing was changed. Please try again in a few minutes.' }
    }
    console.error('plan_checkout_restart_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'We couldn’t start again just now. Nothing was changed. Please try again.' }
  }
}

/** Owner (30 Nov): "Reopen Cashfree window" for an unfinished setup, also after the page was reloaded. */
export async function reopenPlanCheckoutAction(checkoutId: string): Promise<ReopenPlanCheckoutResult> {
  try {
    const own = await ownCheckout(checkoutId, 'buy')
    // Owner (31 Dec): a plain purchase whose first charge date (next_charge_at before approval) has passed is not
    // reopened: approving it now would be a late approval of a date already gone. "Start again" sets a fresh date.
    const plainFirstCharge = plainFirstChargeOf(own?.checkout ?? null)
    if (!own || own.checkout.status !== 'created' || !own.checkout.sessionId || (plainFirstCharge && Date.parse(plainFirstCharge) <= Date.now())) {
      return { ok: false, error: 'This setup can’t be reopened any more. Select “Start again” to set up auto-pay afresh.' }
    }
    return {
      ok: true,
      checkoutId: own.checkout.id,
      subscriptionSessionId: own.checkout.sessionId,
      mode: own.checkout.environment,
      firstCharge: firstChargeOf({ ...own.checkout, firstChargeAt: plainFirstCharge }),
    }
  } catch (error) {
    if (error instanceof BillingForbiddenError) return { ok: false, error: error.userMessage }
    console.error('plan_checkout_reopen_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'We couldn’t reopen the Cashfree window just now. Please try again.' }
  }
}

/** Turns auto-renew off (Cashfree CANCEL). Access continues to the end of the paid period. */
export async function cancelAutoRenewAction(input: { target: PlanCheckoutTarget }): Promise<CancelAutoRenewResult> {
  const parsed = targetSchema.safeParse(input?.target)
  if (!parsed.success) return { ok: false, error: 'We couldn’t find this plan. Refresh the page and try again.' }
  try {
    const { user, subject } = await authorize(parsed.data, 'manage')
    const result = await subscriptionService.cancelAutoRenew({ subject, actorProfileId: user.id })
    refresh(subject)
    const until = formatBillingDate(result.access?.periodEndsAt ?? result.checkout.paidThroughAt)
    const label = PLAN_LABELS[result.checkout.planCode]
    // Auto-pay free trials (PR 4): turned off during the free month (or a coupon's free time after it), before the
    // first payment. After the cancel-by day that payment may already be on its way to the bank.
    const freeUntil = [result.checkout.trialUntil, result.checkout.couponFreeUntil]
      .filter((value): value is string => Boolean(value))
      .reduce<string | null>((best, value) => (!best || Date.parse(value) > Date.parse(best) ? value : best), null)
    const now = new Date()
    if (result.checkout.trialUntil && freeUntil && Date.parse(freeUntil) > now.getTime()) {
      const firstChargeOn = formatBillingDate(freeUntil) ?? until ?? ''
      return { ok: true, message: cancelledMandateTrialLine({ firstChargeOn, lateCancel: pastTrialCancelBy(now, new Date(freeUntil)) }) }
    }
    return {
      ok: true,
      message: until && result.access && result.access.status !== 'cancelled' && result.access.status !== 'expired'
        ? `Auto-renew is off. ${label} stays active until ${until}, and nothing more will be charged.`
        : `Auto-renew is off and nothing more will be charged. ${label} has ended because no paid period was left.`,
    }
  } catch (error) {
    if (error instanceof BillingForbiddenError) return { ok: false, error: error.userMessage }
    if (error instanceof NothingToCancelError) return { ok: false, error: 'Auto-renew is already off for this plan. Refresh the page to see the latest status.' }
    if (error instanceof BillingNotConfiguredError) return { ok: false, error: 'Online payments are switched off right now, so auto-renew can’t be changed here. Contact the Sea N Shore team and we’ll turn it off for you.' }
    if (error instanceof BillingGatewayError) return { ok: false, error: 'Our payment partner didn’t confirm the cancellation, so auto-renew is still on. Please try again in a few minutes.' }
    console.error('plan_cancel_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'We couldn’t turn off auto-renew just now. Nothing was changed. Please try again.' }
  }
}
