'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requirePlatformAdministratorUser } from '@/features/admin/access'
import { siteSettingsRepository, SiteSettingValidationError } from '@/features/site-settings/repository'
import { TEST_TRIAL_DAYS_MAX, TEST_TRIAL_DAYS_MIN, type PlanTrials2027 } from '@/features/site-settings/schemas'
import { accountIdFromText, formatSwitchMoment, mandateTrialsInEffect } from './trial-admin'
import { trialAdminRepository } from './trial-admin-repository'

/**
 * Auto-pay free trials (owner, 10 Dec): Admin › Billing › "Free trials from 1 Jan 2027". Each change is the same
 * pattern as the partial-discount coupon switch: a platform administrator with an authenticator app
 * (requirePlatformAdministratorUser runs the admin MFA gate), saved in the plan_trials_2027 site setting with who
 * changed it, and one audit entry (site_setting.updated, previous and new value: ids only, never names).
 */

export type PlanTrialAdminResult = { ok: true; message: string } | { ok: false; error: string }

const PATHS = ['/admin/billing', '/plans', '/settings/billing']
const SAVE_FAILED = 'We couldn’t save the setting just now. Nothing was changed. Please try again.'

async function requireAdmin() {
  try {
    return await requirePlatformAdministratorUser()
  } catch {
    return null
  }
}

class NothingToChange extends Error {
  constructor(readonly reason: string) {
    super('plan_trials_nothing_to_change')
  }
}

/** Saves one change to plan_trials_2027 (validated, audited, in one transaction) and refreshes the pages that read it. */
async function save(adminId: string, change: (current: PlanTrials2027) => PlanTrials2027, extraPaths: string[] = []): Promise<PlanTrials2027 | PlanTrialAdminResult> {
  try {
    const saved = await siteSettingsRepository.update('plan_trials_2027', change, adminId)
    for (const path of [...PATHS, ...extraPaths]) revalidatePath(path)
    return saved
  } catch (error) {
    if (error instanceof NothingToChange) return { ok: false, error: error.reason }
    if (error instanceof SiteSettingValidationError) return { ok: false, error: error.issues[0] ?? SAVE_FAILED }
    console.error('plan_trials_setting_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: SAVE_FAILED }
  }
}

function failed(value: PlanTrials2027 | PlanTrialAdminResult): value is PlanTrialAdminResult {
  return 'ok' in value
}

const switchSchema = z.object({ setting: z.enum(['trialsOutsideIndia', 'refundWindow48h', 'merchantChargedTrials']), enabled: z.boolean() })
type PlanTrialSwitchSetting = z.infer<typeof switchSchema>['setting']

const SWITCH_MESSAGES = {
  trialsOutsideIndia: {
    on: 'Members and organizations outside India can now start the auto-pay trial.',
    off: 'Members and organizations outside India are no longer offered the auto-pay trial.',
  },
  refundWindow48h: {
    on: 'The 48-hour refund is on: Refunds & cancellation shows it and eligible payments are marked in the trials list.',
    off: 'The 48-hour refund is off: Refunds & cancellation no longer shows it and no payments are marked.',
  },
  merchantChargedTrials: {
    on: 'New auto-pay trials are now charged by Sea N Shore’s billing job when the trial ends. Trials already started are not changed.',
    off: 'New auto-pay trials are charged by Cashfree on the date set at checkout again. Trials started while this was on are still charged by Sea N Shore.',
  },
} as const

/** Owner (31 Dec): the trial fallback needs a database change first; refused until it is applied. */
const MERCHANT_TRIALS_NOT_READY = 'This can’t be turned on yet: the database change it needs has not been applied. Nothing was changed.'

/**
 * "Members outside India can start the auto-pay trial", "48-hour refund after the first trial payment" and (owner
 * 31 Dec) "Charge new trials from our billing job", the trial fallback, which is refused while the database cannot hold
 * such a checkout (trialAdminRepository.merchantTrialsReady).
 */
export async function setPlanTrialSwitchAction(input: { setting: PlanTrialSwitchSetting; enabled: boolean }): Promise<PlanTrialAdminResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can change this setting.' }
  const parsed = switchSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'Choose on or off, then try again.' }
  const { setting, enabled } = parsed.data
  if (setting === 'merchantChargedTrials' && enabled) {
    const ready = await trialAdminRepository.merchantTrialsReady().catch((error: unknown) => {
      console.error('plan_trials_readiness_failed', { message: error instanceof Error ? error.message : null })
      return false
    })
    if (!ready) return { ok: false, error: MERCHANT_TRIALS_NOT_READY }
  }
  const saved = await save(admin.id, (current) => ({ ...current, [setting]: enabled }), setting === 'refundWindow48h' ? ['/refunds'] : [])
  if (failed(saved)) return saved
  return { ok: true, message: SWITCH_MESSAGES[setting][saved[setting] ? 'on' : 'off'] }
}

const kindSchema = z.enum(['profile', 'company'])
const listKey = { profile: 'earlyAccessProfileIds', company: 'earlyAccessCompanyIds' } as const
const kindNoun = { profile: 'member', company: 'organization' } as const

/**
 * Early access (before 1 Jan 2027 only): offer the auto-pay trial to one member or organization now. Takes the pasted
 * id or an admin link that contains it, and refuses an id that no member or organization has.
 */
export async function addEarlyAccessAction(input: { kind: 'profile' | 'company'; account: string }): Promise<PlanTrialAdminResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can change this setting.' }
  const kind = kindSchema.safeParse(input?.kind)
  if (!kind.success) return { ok: false, error: 'Choose a member or an organization, then try again.' }
  const noun = kindNoun[kind.data]
  if (mandateTrialsInEffect(new Date())) return { ok: false, error: `Early access ended on ${formatSwitchMoment()}: everyone is offered the auto-pay trial now.` }
  const id = accountIdFromText(typeof input?.account === 'string' ? input.account.slice(0, 500) : null)
  if (!id) return { ok: false, error: `Paste the ${noun}’s id (or the link to their admin page), then try again.` }
  let account: Awaited<ReturnType<typeof trialAdminRepository.findAccount>>
  try {
    account = await trialAdminRepository.findAccount(kind.data, id)
  } catch (error) {
    console.error('plan_trials_lookup_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: SAVE_FAILED }
  }
  if (!account) return { ok: false, error: `No ${noun} has this id. Check it and try again.` }
  const key = listKey[kind.data]
  const saved = await save(admin.id, (current) => {
    if (current[key].includes(id)) throw new NothingToChange(`${account.name} already has early access. Nothing was changed.`)
    return { ...current, [key]: [...current[key], id] }
  })
  if (failed(saved)) return saved
  return { ok: true, message: `${account.name} can start the auto-pay trial now, before ${formatSwitchMoment()}.` }
}

/** Removes one member or organization from early access. Allowed at any time, also for an account that is gone. */
export async function removeEarlyAccessAction(input: { kind: 'profile' | 'company'; id: string }): Promise<PlanTrialAdminResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can change this setting.' }
  const parsed = z.object({ kind: kindSchema, id: z.string().uuid() }).safeParse(input)
  if (!parsed.success) return { ok: false, error: 'We couldn’t find this account in the list. Refresh the page and try again.' }
  const key = listKey[parsed.data.kind]
  const id = parsed.data.id.toLowerCase()
  const saved = await save(admin.id, (current) => {
    if (!current[key].includes(id)) throw new NothingToChange('This account is not in the early-access list any more. Nothing was changed.')
    return { ...current, [key]: current[key].filter((entry) => entry !== id) }
  })
  if (failed(saved)) return saved
  return { ok: true, message: `The ${kindNoun[parsed.data.kind]} no longer has early access.` }
}

/**
 * Test trial length for early-access accounts before 1 Jan 2027: empty is one month (the real length), otherwise a
 * whole number of days from TEST_TRIAL_DAYS_MIN to TEST_TRIAL_DAYS_MAX.
 */
export async function setTestTrialDaysAction(input: { days: string | number | null }): Promise<PlanTrialAdminResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can change this setting.' }
  const raw = input?.days
  const text = raw === null || raw === undefined ? '' : String(raw).trim()
  const days = text === '' ? null : /^\d{1,3}$/.test(text) ? Number(text) : Number.NaN
  if (days !== null && (!Number.isInteger(days) || days < TEST_TRIAL_DAYS_MIN || days > TEST_TRIAL_DAYS_MAX)) {
    return { ok: false, error: `Enter a whole number of days from ${TEST_TRIAL_DAYS_MIN} to ${TEST_TRIAL_DAYS_MAX}, or leave it empty for 1 month.` }
  }
  const saved = await save(admin.id, (current) => ({ ...current, testTrialDays: days }))
  if (failed(saved)) return saved
  return {
    ok: true,
    message: saved.testTrialDays === null
      ? 'Early-access trials last 1 month.'
      : `Early-access trials started before ${formatSwitchMoment()} last ${saved.testTrialDays} days.`,
  }
}
