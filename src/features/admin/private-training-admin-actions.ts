'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { ADMIN_MFA_REQUIRED_MESSAGE, adminActionMfaMissing } from './mfa-gate'
import { firstPlainIssue } from '@/lib/validation/plain-messages'
import { adminMembershipRepository } from './membership-repository'
import { ALREADY_PAYS_MESSAGE, type TeamGivenFreePlan } from './membership-policy'
import { futureDateProblem, indiaEndsOn, parsePrivateTrainingForm, type PrivateTrainingForm, type PrivateTrainingFormField } from '@/features/learning/company-training/private-training-admin-rules'
import { PrivateTrainingAdminError, privateTrainingAdminRepository } from '@/features/learning/company-training/private-training-admin-repository'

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
  /** A free plan the team gave is there: nothing was changed; ask the admin, then send again with replaceFreePlan. */
  | { ok: false; confirmReplace: { current: string; question: string } }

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

const reasonSchema = z.string().trim()
  .min(5, 'Add a clear reason for giving Organization Pro.')
  .max(1000, 'Keep the reason to 1,000 characters or fewer.')

/** What the admin is shown about the team-given free plan, in plain words. */
function freePlanDescription(freePlan: TeamGivenFreePlan) {
  const ends = freePlan.endsAt ? `until ${indiaEndsOn(freePlan.endsAt)}` : 'no end date'
  const parts = [
    ...(freePlan.plan ? ['Organization Pro'] : []),
    ...(freePlan.grants ? [`${freePlan.grants} free ${freePlan.grants === 1 ? 'ability' : 'abilities'}`] : []),
  ]
  return `This organization has a free plan given by the Sea N Shore team: ${parts.join(' and ')}, ${ends}.`
}

/**
 * "Give Organization Pro until <date>": never a payment. Nothing changes when the organization pays (a warning). A free
 * plan the team gave is replaced only when `replaceFreePlan` is exactly true, after the confirm step; the repository
 * checks the flag again inside its transaction.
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
    })
    if (!result.changed && result.reason === 'confirm_replace') {
      return {
        ok: false,
        confirmReplace: {
          current: freePlanDescription(result.freePlan),
          question: `Replace the free plan with Organization Pro until ${until}?`,
        },
      }
    }
    if (!result.changed) return { ok: false, warning: true, error: ALREADY_PAYS_MESSAGE }
    refresh()
    return {
      ok: true,
      message: result.replacedFreePlan
        ? `The free plan was replaced: Organization Pro until ${result.until}. It ends by itself; no payment or auto-pay was set up.`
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
