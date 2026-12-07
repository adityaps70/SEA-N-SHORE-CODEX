'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { withTransaction } from '@/lib/db/client'
import { requirePlatformAdministratorUser } from '@/features/admin/access'
import { formatMoney, parsePriceToMinor } from '@/features/payments/currency'
import { formatBillingDate } from './billing-view'
import { planCurrencyContext } from './plan-currency-context'
import { revalidatePlanPrices } from './plan-price-cache'
import { siteSettingsRepository } from '@/features/site-settings/repository'
import { addDays, BILLING_INTERVALS, INTERVAL_LABELS, PLAN_LABELS } from './plans'
import { trialService } from './trial-service'
import { TrialNotRunningError } from './trials'
import { ADMIN_TEST_PRICE_MIN_MINOR, createAdminTestPrice, deactivateAdminTestPrice, endManualSubscription, PlanPriceError, replacePlanPrice, subscriptionRepository } from './subscription-repository'
import { BillingGatewayError, BillingNotConfiguredError, billingPaths, NothingToCancelError, subscriptionService } from './subscription-service'

export type AdminBillingResult = { ok: true; message: string } | { ok: false; error: string }

const ADMIN_PATHS = ['/admin/billing', '/plans', '/settings/billing']

async function requireAdmin() {
  try {
    return await requirePlatformAdministratorUser()
  } catch {
    return null
  }
}

const priceSchema = z.object({
  plan: z.enum(['creator_pro', 'organization_pro']),
  interval: z.enum(BILLING_INTERVALS),
  amount: z.string().trim().min(1).max(20),
  /** Owner (6 Dec): INR (default) or the USD price for members outside India. */
  currency: z.enum(['INR', 'USD']).default('INR'),
})

const PRICE_HELP: Record<'INR' | 'USD', string> = {
  INR: 'Enter the new price in rupees, for example 1000 or 999.50.',
  USD: 'Enter the new price in US dollars, for example 12 or 11.99.',
}
const PRICE_RANGE: Record<'INR' | 'USD', string> = {
  INR: 'Prices must be between ₹1.00 and ₹10,00,000.00.',
  USD: 'Prices must be between $1.00 and $1,000,000.00.',
}

/**
 * New price for new subscribers. Creates a new plan_prices row (and later a new Cashfree
 * plan); everyone already subscribed keeps paying the price they signed up for. Owner (6 Dec): the USD price of a plan
 * and interval is its own row; setting it never touches the INR price (and the reverse).
 */
export async function updatePlanPriceAction(input: { plan: string; interval: string; amount: string; currency?: string }): Promise<AdminBillingResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can change prices.' }
  const parsed = priceSchema.safeParse(input)
  const currency = parsed.success ? parsed.data.currency : input.currency === 'USD' ? 'USD' : 'INR'
  if (!parsed.success) return { ok: false, error: PRICE_HELP[currency] }
  const amountMinor = parsePriceToMinor(parsed.data.amount, currency)
  if (amountMinor === null || Number.isNaN(amountMinor)) return { ok: false, error: PRICE_HELP[currency] }
  if (amountMinor < 100 || amountMinor > 100000000) return { ok: false, error: PRICE_RANGE[currency] }
  try {
    const price = await withTransaction((tx) => replacePlanPrice(tx, {
      plan: parsed.data.plan,
      interval: parsed.data.interval,
      amountMinor,
      adminId: admin.id,
      currency,
    }))
    for (const path of ADMIN_PATHS) revalidatePath(path)
    // The public landing and /pricing pages read prices from a shared cache (Round 14, 3.8).
    revalidatePlanPrices()
    const who = currency === 'USD' ? 'new subscribers outside India (once USD prices are on)' : 'new subscribers'
    return {
      ok: true,
      message: `${PLAN_LABELS[price.planCode]} ${INTERVAL_LABELS[price.interval].adjective.toLowerCase()} is now ${formatMoney(price.amountMinor, price.currency)} for ${who}. Existing subscribers keep their current price.`,
    }
  } catch (error) {
    if (error instanceof PlanPriceError && error.code === 'price_unchanged') return { ok: false, error: 'That is already the current price. Nothing was changed.' }
    if (error instanceof PlanPriceError) return { ok: false, error: PRICE_RANGE[currency] }
    console.error('admin_plan_price_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'The price could not be saved. Nothing was changed. Please try again.' }
  }
}

/**
 * Owner (6 Dec): Admin › Billing › "USD prices for members outside India" (off by default). Saved in site settings with
 * the administrator and an audit entry (site_setting.updated, previous and new value). Members outside India see USD
 * only while this, the Cashfree international flag and this year's LUT are all in place, and only for a plan with a
 * USD price for every interval it sells in rupees. Existing subscribers never change currency.
 */
export async function setUsdPlanPricesAction(input: { enabled: boolean }): Promise<AdminBillingResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can change this setting.' }
  const parsed = z.object({ enabled: z.boolean() }).safeParse(input)
  if (!parsed.success) return { ok: false, error: 'Choose on or off, then try again.' }
  try {
    const saved = await siteSettingsRepository.set('usd_plan_prices', { enabledAbroad: parsed.data.enabled }, admin.id)
    planCurrencyContext.forgetSwitch()
    for (const path of [...ADMIN_PATHS, '/pricing', '/']) revalidatePath(path)
    return {
      ok: true,
      message: saved.enabledAbroad
        ? 'USD prices are switched on. Members outside India see them once Cashfree international payments and this year’s LUT are in place (other servers pick this up within a minute).'
        : 'USD prices are off. Everyone sees and pays rupee prices; existing USD subscriptions keep their currency.',
    }
  } catch (error) {
    console.error('admin_usd_switch_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'We couldn’t save the setting just now. Nothing was changed. Please try again.' }
  }
}

const testPriceSchema = z.object({ plan: z.enum(['creator_pro', 'organization_pro']), amount: z.string().trim().min(1).max(20) })

/**
 * Owner (2 Dec), for a supervised live test of Plan coupons Part B: a "Test price (admins only)" charged every day,
 * at least ₹10. Only platform administrators can create it, see it on their billing page and check out with it;
 * it is never on the public pages, their cache or the plan cards, and member prices are not touched.
 */
export async function createAdminTestPriceAction(input: { plan: string; amount: string }): Promise<AdminBillingResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can create test prices.' }
  const parsed = testPriceSchema.safeParse(input)
  const amountMinor = parsed.success ? parsePriceToMinor(parsed.data.amount, 'INR') : null
  if (!parsed.success || amountMinor === null || Number.isNaN(amountMinor)) return { ok: false, error: 'Enter the test price in rupees, for example 10.' }
  if (amountMinor < ADMIN_TEST_PRICE_MIN_MINOR || amountMinor > 100000000) return { ok: false, error: 'A test price is between ₹10.00 and ₹10,00,000.00.' }
  try {
    const price = await withTransaction((tx) => createAdminTestPrice(tx, { plan: parsed.data.plan, amountMinor, adminId: admin.id }))
    for (const path of ADMIN_PATHS) revalidatePath(path)
    return { ok: true, message: `Test price (admins only) for ${PLAN_LABELS[price.planCode]}: ${formatMoney(price.amountMinor, 'INR')} ${INTERVAL_LABELS[price.interval].per}. Only administrators can see and use it.` }
  } catch (error) {
    if (error instanceof PlanPriceError) return { ok: false, error: 'A test price is between ₹10.00 and ₹10,00,000.00.' }
    console.error('admin_test_price_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'The test price could not be saved. Nothing was changed. Please try again.' }
  }
}

/** Owner (2 Dec): switch an admin-only test price off. Test mandates already set up keep their price row. */
export async function switchOffAdminTestPriceAction(input: { priceId: string }): Promise<AdminBillingResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can change test prices.' }
  const parsed = z.string().uuid().safeParse(input?.priceId)
  if (!parsed.success) return { ok: false, error: 'We couldn’t find this test price. Refresh the page and try again.' }
  try {
    const price = await withTransaction((tx) => deactivateAdminTestPrice(tx, { priceId: parsed.data, adminId: admin.id }))
    if (!price) return { ok: false, error: 'This test price is already off.' }
    for (const path of ADMIN_PATHS) revalidatePath(path)
    return { ok: true, message: `The ${PLAN_LABELS[price.planCode]} test price is off.` }
  } catch (error) {
    console.error('admin_test_price_off_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'The test price could not be switched off just now. Please try again.' }
  }
}

const cancelSchema = z.object({ accessId: z.string().uuid(), mode: z.enum(['period_end', 'now']) })

/** Admin cancel: stop auto-renew (access to period end) or end access now. */
export async function adminCancelSubscriptionAction(input: { accessId: string; mode: 'period_end' | 'now' }): Promise<AdminBillingResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can cancel subscriptions.' }
  const parsed = cancelSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'We couldn’t find this subscription. Refresh the page and try again.' }
  const endNow = parsed.data.mode === 'now'
  try {
    const access = await subscriptionRepository.getAccessById(parsed.data.accessId)
    if (!access) return { ok: false, error: 'We couldn’t find this subscription. Refresh the page and try again.' }
    const checkout = access.billingProvider === 'cashfree' && access.providerSubscriptionId
      ? await subscriptionRepository.getCheckoutByProviderSubscriptionId(access.providerSubscriptionId)
      : null
    let accessUntil: string | null = null
    if (checkout) {
      const result = await subscriptionService.cancelCheckout(checkout, { actorProfileId: admin.id, actorType: 'admin', endNow })
      accessUntil = result.access?.periodEndsAt ?? null
    } else {
      const ended = await withTransaction((tx) => endManualSubscription(tx, { accessId: access.id, adminId: admin.id, endNow, now: new Date() }))
      accessUntil = ended?.periodEndsAt ?? null
    }
    for (const path of [...ADMIN_PATHS, ...billingPaths(access.subject)]) revalidatePath(path)
    const label = PLAN_LABELS[access.planCode]
    return {
      ok: true,
      message: endNow
        ? `${label} has ended now and nothing more will be charged.`
        : `Auto-renew is off. ${label} stays active until ${formatBillingDate(accessUntil) ?? 'the end of its period'}, and nothing more will be charged.`,
    }
  } catch (error) {
    if (error instanceof NothingToCancelError) return { ok: false, error: 'This subscription is already cancelled.' }
    if (error instanceof BillingNotConfiguredError) return { ok: false, error: 'Cashfree is not connected (or is set to a different environment than this subscription), so the mandate can’t be cancelled from here. Cancel it in the Cashfree dashboard.' }
    if (error instanceof BillingGatewayError) return { ok: false, error: `Cashfree didn’t confirm the cancellation${error.providerMessage ? ` (${error.providerMessage.replace(/\.$/, '')})` : ''}. Nothing was changed. Try again, or cancel it in the Cashfree dashboard.` }
    console.error('admin_subscription_cancel_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'The subscription could not be cancelled just now. Nothing was changed. Please try again.' }
  }
}

const extendTrialSchema = z.object({ trialId: z.string().uuid(), days: z.number().int().min(1).max(365) })

/** Admin: give a running free trial more time (days from its current end). */
export async function adminExtendTrialAction(input: { trialId: string; days: number }): Promise<AdminBillingResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can change trials.' }
  const parsed = extendTrialSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'Enter how many days to add, between 1 and 365.' }
  try {
    const current = await subscriptionRepository.listTrialsForAdmin(500).then((rows) => rows.find((row) => row.trial.id === parsed.data.trialId)?.trial ?? null)
    if (!current) return { ok: false, error: 'We couldn’t find this trial. Refresh the page and try again.' }
    const base = Math.max(Date.parse(current.endsAt), Date.now())
    const result = await trialService.extend({ trialId: parsed.data.trialId, endsAt: addDays(new Date(base), parsed.data.days), actor: { type: 'admin', profileId: admin.id } })
    for (const path of [...ADMIN_PATHS, ...billingPaths(result.trial.subject)]) revalidatePath(path)
    return { ok: true, message: `The ${PLAN_LABELS[result.trial.planCode]} trial now ends on ${formatBillingDate(result.trial.endsAt)}.` }
  } catch (error) {
    if (error instanceof TrialNotRunningError) return { ok: false, error: 'This trial is not running any more, so it can’t be extended.' }
    console.error('admin_trial_extend_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'The trial could not be extended just now. Nothing was changed. Please try again.' }
  }
}

/** Admin: end a running free trial now; the account returns to the free plan at once. */
export async function adminEndTrialAction(input: { trialId: string }): Promise<AdminBillingResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can change trials.' }
  const parsed = z.string().uuid().safeParse(input?.trialId)
  if (!parsed.success) return { ok: false, error: 'We couldn’t find this trial. Refresh the page and try again.' }
  try {
    const result = await trialService.end({ trialId: parsed.data, actor: { type: 'admin', profileId: admin.id } })
    for (const path of [...ADMIN_PATHS, ...billingPaths(result.trial.subject)]) revalidatePath(path)
    return { ok: true, message: `The ${PLAN_LABELS[result.trial.planCode]} trial has ended. The account is on the free plan now; nothing was deleted.` }
  } catch (error) {
    if (error instanceof TrialNotRunningError) return { ok: false, error: 'This trial is not running any more.' }
    console.error('admin_trial_end_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'The trial could not be ended just now. Nothing was changed. Please try again.' }
  }
}
