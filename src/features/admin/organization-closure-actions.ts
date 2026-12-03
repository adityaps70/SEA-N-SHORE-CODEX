'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { firstPlainIssue } from '@/lib/validation/plain-messages'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { ADMIN_MFA_REQUIRED_MESSAGE, adminActionMfaMissing } from '@/features/admin/mfa-gate'
import { adminRepository } from '@/features/admin/repository'
import { ORGANIZATION_CLOSURE_REASON_MAX, ORGANIZATION_LIVE_SUBSCRIPTION_MESSAGE } from '@/features/organizations/organization-closure'
import { clearOrganizationPublicPage } from '@/features/organizations/public-page-refresh'

/**
 * Organization closure (owner, 3 Dec; migration 0116): Admin › Organizations › Close organization. A platform
 * administrator (with MFA step-up) closes an organization: its page and everything published as it are hidden, its
 * workspace is closed, nothing is deleted, and the audit log records who, when and why. Reopen undoes it, also
 * audited.
 */
export type OrganizationClosureActionState = { status: 'idle' | 'saved' | 'error'; message?: string; revision: number }

const closureSchema = z.object({
  companyId: z.string().uuid(),
  reason: z.string().trim().min(1, 'Give a reason.').max(ORGANIZATION_CLOSURE_REASON_MAX, `Keep the reason under ${ORGANIZATION_CLOSURE_REASON_MAX} characters.`),
  confirm: z.literal('yes', { error: 'Tick the box to confirm.' }),
})

function parse(formData: FormData) {
  return closureSchema.safeParse({
    companyId: formData.get('companyId'),
    reason: typeof formData.get('reason') === 'string' ? formData.get('reason') : '',
    confirm: formData.get('confirm') ?? undefined,
  })
}

async function refreshPublicPages(slug: string, companyId: string) {
  revalidatePath('/admin/organizations')
  revalidatePath(`/admin/organizations/close/${companyId}`)
  revalidatePath('/organizations')
  revalidatePath(`/organizations/${slug}`)
  revalidatePath('/jobs')
  revalidatePath('/learn')
  await clearOrganizationPublicPage({ slug }, { immediate: true })
}

type Authorized = { ok: true; userId: string } | { ok: false; state: OrganizationClosureActionState }

/** Signed in, and the administrator's MFA step-up is fresh. The repository re-checks the platform-admin role. */
async function authorize(revision: number): Promise<Authorized> {
  let userId: string
  try {
    userId = (await requireAwsUser()).id
  } catch {
    return { ok: false, state: { status: 'error', message: 'Your session may have expired. Sign in again.', revision } }
  }
  if (await adminActionMfaMissing(userId)) return { ok: false, state: { status: 'error', message: ADMIN_MFA_REQUIRED_MESSAGE, revision } }
  return { ok: true, userId }
}

function errorMessage(error: unknown, fallback: string) {
  const code = error instanceof Error ? error.message : ''
  if (code === 'admin_forbidden') return 'Only Sea N Shore administrators can close or reopen an organization.'
  if (code === 'organization_not_found') return 'That organization no longer exists.'
  if (code === 'organization_already_closed') return 'This organization is already closed.'
  if (code === 'organization_not_closed') return 'This organization is not closed.'
  if (code === 'organization_live_subscription') return ORGANIZATION_LIVE_SUBSCRIPTION_MESSAGE
  return fallback
}

export async function closeOrganizationAction(previous: OrganizationClosureActionState, formData: FormData): Promise<OrganizationClosureActionState> {
  const revision = previous.revision + 1
  const parsed = parse(formData)
  if (!parsed.success) return { status: 'error', message: firstPlainIssue(parsed.error, 'Check the form and try again.'), revision }

  const auth = await authorize(revision)
  if (!auth.ok) return auth.state

  let slug: string
  try {
    slug = (await adminRepository.closeOrganization(auth.userId, parsed.data.companyId, parsed.data.reason)).slug
  } catch (error) {
    return { status: 'error', message: errorMessage(error, 'We could not close the organization. Please try again.'), revision }
  }
  await refreshPublicPages(slug, parsed.data.companyId)
  return { status: 'saved', message: 'Organization closed.', revision }
}

export async function reopenOrganizationAction(previous: OrganizationClosureActionState, formData: FormData): Promise<OrganizationClosureActionState> {
  const revision = previous.revision + 1
  const parsed = parse(formData)
  if (!parsed.success) return { status: 'error', message: firstPlainIssue(parsed.error, 'Check the form and try again.'), revision }

  const auth = await authorize(revision)
  if (!auth.ok) return auth.state

  let slug: string
  try {
    slug = (await adminRepository.reopenOrganization(auth.userId, parsed.data.companyId, parsed.data.reason)).slug
  } catch (error) {
    return { status: 'error', message: errorMessage(error, 'We could not reopen the organization. Please try again.'), revision }
  }
  await refreshPublicPages(slug, parsed.data.companyId)
  return { status: 'saved', message: 'Organization reopened.', revision }
}
