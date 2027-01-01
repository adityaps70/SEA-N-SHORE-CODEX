'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { ADMIN_MFA_REQUIRED_MESSAGE, adminActionMfaMissing } from './mfa-gate'
import { firstPlainIssue } from '@/lib/validation/plain-messages'
import { adminMembershipRepository } from './membership-repository'
import {
  ALREADY_PAYS_MESSAGE,
  AUTO_PAY_PAYMENT_WAITING_MESSAGES,
  AUTO_PAY_SETUP_PENDING_MESSAGE,
  AUTO_PAY_UNCHECKED_MESSAGES,
  CANCELLED_AUTO_PAY_CLEAR_LINE,
  TRIAL_AUTO_PAY_MESSAGE,
  UNFINISHED_SETUP_ENDED_LINE,
  type TeamGivenFreePlan,
} from './membership-policy'
// Owner, 30 Dec 2026: the one payment-provider call here, read only (a cancelled auto-pay or an unfinished auto-pay
// setup has ended, with no payment waiting).
import { checkAutoPayStatus } from './auto-pay-status-check'
import { futureDateProblem, indiaEndsOn, indiaToday, parsePrivateTrainingForm, type PrivateTrainingForm, type PrivateTrainingFormField } from '@/features/learning/company-training/private-training-admin-rules'
import { PrivateTrainingAdminError, privateTrainingAdminRepository } from '@/features/learning/company-training/private-training-admin-repository'
import { IncludedAdminError, includedCoursesRepository } from '@/features/learning/company-training/included-courses-repository'
import {
  INCLUDED_SWITCHED_OFF_MESSAGE,
  INCLUDED_SWITCHED_ON_MESSAGE,
  PLATFORM_COURSES_CLEARED_MESSAGE,
  PLATFORM_COURSES_SET_MESSAGE,
} from '@/features/learning/company-training/included-courses-rules'

/**
 * Admin › Organizations › (organization): the "Private training" section and "Give Organization Pro until <date>"
 * (owner, 29 Dec 2026). Platform administrators only: the repositories check the administrator role again inside
 * each write, and every action needs the admin's second factor like the other entitlement actions.
 */

export type PrivateTrainingAdminResult =
  | { ok: true; message: string }
  | { ok: false; error: string; fieldErrors?: Partial<Record<PrivateTrainingFormField, string>> }

export type OrganizationProGrantResult =
  | { ok: true; message: string }
  | { ok: false; error: string; warning?: boolean }
  /**
   * A free plan the team gave or a free trial with no auto-pay is there: nothing was changed; ask the admin, then send
   * again with replaceFreePlan. `warning` is set when the new end date is earlier than the current one.
   */
  | { ok: false; confirmReplace: { what: string; current: string; question: string; warning: string | null } }

const companyIdSchema = z.string().uuid()

function refresh() {
  try {
    revalidatePath('/admin/organizations')
    revalidatePath('/admin/organizations/[applicationId]', 'page')
  } catch {
    // Best effort.
  }
}

function privateTrainingError(error: unknown) {
  if (error instanceof PrivateTrainingAdminError) {
    switch (error.code) {
      case 'admin_forbidden': return 'Only Sea N Shore administrators can change private training.'
      case 'company_not_found': return 'This organization could not be found.'
      case 'private_training_already_on': return 'Private training is already on for this organization. Reload the page to edit it.'
      case 'private_training_not_on': return 'Private training is not on for this organization. Reload the page.'
    }
  }
  return 'The private training change could not be saved. Please try again.'
}

async function adminId(): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const admin = await requireAwsUser()
  if (await adminActionMfaMissing(admin.id)) return { ok: false, error: ADMIN_MFA_REQUIRED_MESSAGE }
  return { ok: true, id: admin.id }
}

/** Switch on (every limit and the end date are required) or edit the limits and end date. */
export async function savePrivateTraining(companyId: string, mode: 'switch_on' | 'update', form: PrivateTrainingForm): Promise<PrivateTrainingAdminResult> {
  const company = companyIdSchema.safeParse(companyId)
  if (!company.success || (mode !== 'switch_on' && mode !== 'update')) return { ok: false, error: 'This organization could not be found.' }
  const parsed = parsePrivateTrainingForm(form ?? {})
  if (!parsed.ok) return { ok: false, error: 'Check the highlighted fields.', fieldErrors: parsed.errors }
  try {
    const admin = await adminId()
    if (!admin.ok) return { ok: false, error: admin.error }
    if (mode === 'switch_on') {
      await privateTrainingAdminRepository.switchOn(admin.id, company.data, parsed.limits)
      refresh()
      return { ok: true, message: 'Private training is on for this organization.' }
    }
    const result = await privateTrainingAdminRepository.update(admin.id, company.data, parsed.limits)
    refresh()
    return { ok: true, message: result.changed ? 'Private training limits saved.' : 'Nothing changed.' }
  } catch (error) {
    return { ok: false, error: privateTrainingError(error) }
  }
}

/** Switch off, after the confirm step in the form. */
export async function switchOffPrivateTraining(companyId: string): Promise<PrivateTrainingAdminResult> {
  const company = companyIdSchema.safeParse(companyId)
  if (!company.success) return { ok: false, error: 'This organization could not be found.' }
  try {
    const admin = await adminId()
    if (!admin.ok) return { ok: false, error: admin.error }
    await privateTrainingAdminRepository.switchOff(admin.id, company.data)
    refresh()
    return { ok: true, message: 'Private training is off. The organization’s staff-only courses are closed to its staff; nothing was deleted.' }
  } catch (error) {
    return { ok: false, error: privateTrainingError(error) }
  }
}

function includedAdminError(error: unknown) {
  if (error instanceof IncludedAdminError) {
    switch (error.code) {
      case 'admin_forbidden': return 'Only Sea N Shore administrators can change this.'
      case 'company_not_found': return 'This organization could not be found.'
      case 'company_not_verified': return 'Only a verified organization that is not closed can be Sea N Shore’s own organization.'
      case 'private_training_not_set_up': return 'Switch private training on for this organization first.'
    }
  }
  return 'The change could not be saved. Please try again.'
}

/**
 * Our own public courses free for staff (owner, 30 Dec 2026), rule 6: make this organization Sea N Shore's own
 * (`set`), or clear the setting (`clear`). Platform administrators only (second factor here, the role again inside the
 * write); every change is logged with the old and new organization id.
 */
export async function setPlatformCoursesOrganization(companyId: string, change: 'set' | 'clear'): Promise<PrivateTrainingAdminResult> {
  const company = companyIdSchema.safeParse(companyId)
  if (!company.success || (change !== 'set' && change !== 'clear')) return { ok: false, error: 'This organization could not be found.' }
  try {
    const admin = await adminId()
    if (!admin.ok) return { ok: false, error: admin.error }
    const result = await includedCoursesRepository.setPlatformCoursesCompany(admin.id, change === 'set' ? company.data : null)
    refresh()
    if (!result.changed) return { ok: true, message: 'Nothing changed.' }
    return { ok: true, message: change === 'set' ? PLATFORM_COURSES_SET_MESSAGE : PLATFORM_COURSES_CLEARED_MESSAGE }
  } catch (error) {
    return { ok: false, error: includedAdminError(error) }
  }
}

/** The organization's "Sea N Shore's courses" switch (off by default; counts only while its private training is on). */
export async function setIncludedPlatformCourses(companyId: string, on: boolean): Promise<PrivateTrainingAdminResult> {
  const company = companyIdSchema.safeParse(companyId)
  if (!company.success || typeof on !== 'boolean') return { ok: false, error: 'This organization could not be found.' }
  try {
    const admin = await adminId()
    if (!admin.ok) return { ok: false, error: admin.error }
    const result = await includedCoursesRepository.setIncludesPlatformCourses(admin.id, company.data, on)
    refresh()
    if (!result.changed) return { ok: true, message: 'Nothing changed.' }
    return { ok: true, message: on ? INCLUDED_SWITCHED_ON_MESSAGE : INCLUDED_SWITCHED_OFF_MESSAGE }
  } catch (error) {
    return { ok: false, error: includedAdminError(error) }
  }
}

const reasonSchema = z.string().trim()
  .min(5, 'Add a clear reason for giving Organization Pro.')
  .max(1000, 'Keep the reason to 1,000 characters or fewer.')

/** What is being replaced: the free plan, the free trial, or both. */
function replacedWhat(freePlan: TeamGivenFreePlan) {
  const team = freePlan.plan || freePlan.grants > 0
  if (freePlan.trialEndsAt && team) return 'free trial and the free plan'
  return freePlan.trialEndsAt ? 'free trial' : 'free plan'
}

/** What the admin is shown before replacing a free plan or a free trial, in plain words. */
function replaceConfirm(freePlan: TeamGivenFreePlan, until: string, endsSooner: boolean) {
  const sentences: string[] = []
  if (freePlan.plan || freePlan.grants) {
    const ends = freePlan.endsAt ? `until ${indiaEndsOn(freePlan.endsAt)}` : 'no end date'
    const parts = [
      ...(freePlan.plan ? ['Organization Pro'] : []),
      ...(freePlan.grants ? [`${freePlan.grants} free ${freePlan.grants === 1 ? 'ability' : 'abilities'}`] : []),
    ]
    sentences.push(`This organization has a free plan given by the Sea N Shore team: ${parts.join(' and ')}, ${ends}.`)
  }
  if (freePlan.trialEndsAt && (freePlan.trialAutoPayCancelled || freePlan.trialSetupEnded)) {
    const lines = [
      ...(freePlan.trialAutoPayCancelled ? [CANCELLED_AUTO_PAY_CLEAR_LINE] : []),
      ...(freePlan.trialSetupEnded ? [UNFINISHED_SETUP_ENDED_LINE] : []),
    ]
    sentences.push(`This organization has a free trial ending ${indiaEndsOn(freePlan.trialEndsAt)}. ${lines.join(' ')}`)
    sentences.push('Replacing it uses up the organization’s one free trial: it can’t start another.')
  } else if (freePlan.trialEndsAt) {
    sentences.push(`This organization has a free trial (no auto-pay) ending ${indiaEndsOn(freePlan.trialEndsAt)}.`)
    sentences.push('Replacing it uses up the organization’s one free trial: it can’t start another.')
  }
  const what = replacedWhat(freePlan)
  return {
    what,
    current: sentences.join(' '),
    question: `Replace the ${what} with Organization Pro until ${until}?`,
    warning: endsSooner && freePlan.currentEndsAt
      ? `The new end date (${until}) is earlier than the current one (${indiaEndsOn(freePlan.currentEndsAt)}). The organization will lose access sooner.`
      : null,
  }
}

/**
 * "Give Organization Pro until <date>": never a payment. Nothing changes when the organization pays, or has a trial
 * with auto-pay (a warning each). A free plan the team gave, or a free trial with no auto-pay, is replaced only when
 * `replaceFreePlan` is exactly true, after the confirm step; the repository checks the flag inside its transaction.
 */
export async function giveOrganizationProUntil(input: { companyId: string; until: string; reason: string; replaceFreePlan?: boolean }): Promise<OrganizationProGrantResult> {
  const company = companyIdSchema.safeParse(input?.companyId)
  if (!company.success) return { ok: false, error: 'This organization could not be found.' }
  const dateProblem = futureDateProblem(typeof input.until === 'string' ? input.until : '', 'End date')
  if (dateProblem) return { ok: false, error: dateProblem }
  const reason = reasonSchema.safeParse(input.reason ?? '')
  if (!reason.success) return { ok: false, error: firstPlainIssue(reason.error, 'Add a clear reason for giving Organization Pro.') }
  const until = input.until.trim()
  try {
    const admin = await adminId()
    if (!admin.ok) return { ok: false, error: admin.error }
    const result = await adminMembershipRepository.grantOrganizationProUntil(admin.id, {
      companyId: company.data,
      until,
      reason: reason.data,
      replaceFreePlan: input.replaceFreePlan === true,
    }, { checkAutoPayStatus })
    if (!result.changed && result.reason === 'confirm_replace') {
      return { ok: false, confirmReplace: replaceConfirm(result.freePlan, until, result.endsSooner) }
    }
    if (!result.changed && result.reason === 'trial_auto_pay') return { ok: false, warning: true, error: TRIAL_AUTO_PAY_MESSAGE }
    if (!result.changed && result.reason === 'auto_pay_payment_waiting') return { ok: false, warning: true, error: AUTO_PAY_PAYMENT_WAITING_MESSAGES[result.setup] }
    if (!result.changed && result.reason === 'auto_pay_unchecked') return { ok: false, warning: true, error: AUTO_PAY_UNCHECKED_MESSAGES[result.setup] }
    if (!result.changed && result.reason === 'auto_pay_setup_pending') {
      const expiresOn = result.expiresAt && !Number.isNaN(Date.parse(result.expiresAt)) ? indiaToday(new Date(result.expiresAt)) : null
      return { ok: false, warning: true, error: expiresOn ? `${AUTO_PAY_SETUP_PENDING_MESSAGE} It expires on ${expiresOn}.` : AUTO_PAY_SETUP_PENDING_MESSAGE }
    }
    if (!result.changed) return { ok: false, warning: true, error: ALREADY_PAYS_MESSAGE }
    refresh()
    return {
      ok: true,
      message: result.replacedFreePlan
        ? `The ${replacedWhat(result.replacedFreePlan)} ${replacedWhat(result.replacedFreePlan).includes(' and ') ? 'were' : 'was'} replaced: Organization Pro until ${result.until}. It ends by itself; no payment or auto-pay was set up.`
        : `Organization Pro given until ${result.until}. It ends by itself; no payment or auto-pay was set up.`,
    }
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (code === 'admin_forbidden') return { ok: false, error: 'You do not have permission to manage entitlements.' }
    if (code === 'admin_pro_until_past') return { ok: false, error: 'The end date must be after today.' }
    if (code === 'admin_entitlement_subject_invalid') return { ok: false, error: 'This organization could not be found.' }
    return { ok: false, error: 'Organization Pro could not be given. Please try again.' }
  }
}
