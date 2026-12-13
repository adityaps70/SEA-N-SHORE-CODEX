'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { ADMIN_MFA_REQUIRED_MESSAGE, adminActionMfaMissing } from './mfa-gate'
import { adminRepository, type AdminCompanyAccessDecision, type AdminOrganizationDecision } from './repository'
import { MODERATION_TARGET_TYPES, type ModerationAction } from '@/features/moderation/types'
import { accessRequestErrorMessage } from '@/features/organizations/access-request-messages'
import { clearOrganizationPublicPage } from '@/features/organizations/public-page-refresh'
import { COMPANY_ACCESS_REQUEST_ROLES, type CompanyAccessRequestRole } from '@/features/organizations/types'
import { firstPlainIssue } from '@/lib/validation/plain-messages'

const accessReviewSchema = z.object({
  requestId: z.string().uuid(),
  decision: z.enum(['approved', 'rejected']),
  grantedRole: z.enum(COMPANY_ACCESS_REQUEST_ROLES).nullable(),
  reviewerNote: z.preprocess(
    (value) => {
      if (typeof value !== 'string') return null
      const normalized = value.trim()
      return normalized || null
    },
    z.string().max(4000).nullable(),
  ),
}).superRefine((value, context) => {
  if (value.decision === 'rejected' && !value.reviewerNote) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['reviewerNote'],
      message: 'Add a note explaining the decision. The requester and the organization will see it.',
    })
  }
})

const reviewSchema = z.object({
  applicationId: z.string().uuid(),
  decision: z.enum(['approved', 'changes_requested', 'rejected', 'suspended']),
  reviewerNote: z.preprocess(
    (value) => {
      if (typeof value !== 'string') return null
      const normalized = value.trim()
      return normalized || null
    },
    z.string().max(4000).nullable(),
  ),
}).superRefine((value, context) => {
  if (value.decision !== 'approved' && !value.reviewerNote) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['reviewerNote'],
      message: 'A reviewer note is required for this decision.',
    })
  }
})

export type AdminReviewActionResult = { ok: true } | { ok: false; error: string }

const moderationSchema = z.object({
  targetType: z.enum(MODERATION_TARGET_TYPES),
  targetId: z.string().uuid(),
  action: z.enum(['reviewing', 'dismiss', 'resolve', 'remove', 'restore']),
  note: z.preprocess(
    (value) => {
      if (typeof value !== 'string') return null
      const normalized = value.trim()
      return normalized || null
    },
    z.string().max(4000).nullable(),
  ),
}).superRefine((value, context) => {
  if (value.action !== 'reviewing' && !value.note) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['note'],
      message: 'Add a moderation note for this action.',
    })
  }
})

export type AdminModerationActionResult = { ok: true } | { ok: false; error: string }

/**
 * Sea N Shore fallback decision on an organization access request. The
 * repository re-checks, inside the transaction, that the caller is a platform
 * administrator and that the fallback rules allow a platform decision.
 */
export async function reviewCompanyAccessRequest(
  requestId: string,
  decision: AdminCompanyAccessDecision,
  reviewerNote: string | null,
  grantedRole: CompanyAccessRequestRole | null = null,
): Promise<AdminReviewActionResult> {
  const parsed = accessReviewSchema.safeParse({ requestId, decision, reviewerNote, grantedRole })
  if (!parsed.success) {
    return { ok: false, error: firstPlainIssue(parsed.error, 'Invalid organization access review request.') }
  }

  const user = await requireAwsUser()
  if (await adminActionMfaMissing(user.id)) return { ok: false, error: ADMIN_MFA_REQUIRED_MESSAGE }
  try {
    await adminRepository.reviewCompanyAccessRequest(
      user.id,
      parsed.data.requestId,
      parsed.data.decision,
      parsed.data.reviewerNote,
      parsed.data.decision === 'approved' ? parsed.data.grantedRole : null,
    )
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (code === 'admin_forbidden') {
      return { ok: false, error: 'You do not have permission to review organization access requests.' }
    }
    if (code === 'company_access_request_review_forbidden') {
      return { ok: false, error: 'This organization access request has already been reviewed.' }
    }
    return { ok: false, error: accessRequestErrorMessage(code) }
  }

  revalidatePath('/admin')
  revalidatePath('/admin/access')
  revalidatePath('/organizations')
  return { ok: true }
}

export async function reviewOrganizationApplication(
  applicationId: string,
  decision: AdminOrganizationDecision,
  reviewerNote: string | null,
): Promise<AdminReviewActionResult> {
  const parsed = reviewSchema.safeParse({ applicationId, decision, reviewerNote })
  if (!parsed.success) {
    return { ok: false, error: firstPlainIssue(parsed.error, 'Invalid organization review request.') }
  }

  const user = await requireAwsUser()
  if (await adminActionMfaMissing(user.id)) return { ok: false, error: ADMIN_MFA_REQUIRED_MESSAGE }

  try {
    await adminRepository.reviewOrganizationApplication(
      user.id,
      parsed.data.applicationId,
      parsed.data.decision,
      parsed.data.reviewerNote,
    )
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (code === 'admin_forbidden') {
      return { ok: false, error: 'You do not have permission to review organization applications.' }
    }
    if (code === 'organization_out_of_scope') {
      return { ok: false, error: 'This organization is not in your countries. A Sea N Shore administrator handles it.' }
    }
    if (code === 'organization_review_transition_forbidden') {
      return { ok: false, error: 'This organization application cannot move to that review state.' }
    }
    if (code === 'organization_application_not_found') {
      return { ok: false, error: 'This organization application could not be found.' }
    }
    return { ok: false, error: 'The organization review could not be saved. Please try again.' }
  }

  // Round ARCH (Phase 2): approval opens the public page; suspension or rejection must take it down now
  // (signed out it is then not found). Either way clear CloudFront at once, without the per-minute wait.
  await clearOrganizationPublicPage({
    resolveSlug: async () => (await adminRepository.getOrganizationApplicationReview(user.id, parsed.data.applicationId))?.company.slug,
  }, { immediate: true })

  revalidatePath('/admin')
  revalidatePath('/admin/organizations')
  revalidatePath(`/admin/organizations/${parsed.data.applicationId}`)
  revalidatePath('/hiring')
  revalidatePath('/hiring/organization')
  return { ok: true }
}

export async function moderateContent(input: {
  targetType: (typeof MODERATION_TARGET_TYPES)[number]
  targetId: string
  action: ModerationAction
  note?: string | null
}): Promise<AdminModerationActionResult> {
  const parsed = moderationSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: firstPlainIssue(parsed.error, 'Invalid moderation request.') }
  }

  const user = await requireAwsUser()
  if (await adminActionMfaMissing(user.id)) return { ok: false, error: ADMIN_MFA_REQUIRED_MESSAGE }
  try {
    await adminRepository.moderateContent(user.id, {
      targetType: parsed.data.targetType,
      targetId: parsed.data.targetId,
      action: parsed.data.action,
      note: parsed.data.note,
    })
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (code === 'admin_forbidden') {
      return { ok: false, error: 'You do not have permission to moderate platform content.' }
    }
    if (code === 'moderation_case_not_found') {
      return { ok: false, error: 'This moderation case could not be found.' }
    }
    // Round GP Part E: country admins.
    if (code === 'moderation_out_of_scope') {
      return { ok: false, error: 'This content is not in your countries. A Sea N Shore administrator handles it.' }
    }
    if (code === 'moderation_profile_platform_only') {
      return { ok: false, error: 'Only Sea N Shore administrators act on reported member profiles and private messages.' }
    }
    if (code === 'moderation_target_not_found') {
      return { ok: false, error: 'The reported content is no longer available.' }
    }
    if (code === 'moderation_restore_forbidden') {
      return { ok: false, error: 'This content was not removed by moderation, so it cannot be restored from this console.' }
    }
    return { ok: false, error: 'The moderation action could not be saved. Please try again.' }
  }

  revalidatePath('/admin')
  revalidatePath('/admin/moderation')
  if (parsed.data.targetType === 'post' || parsed.data.targetType === 'comment') {
    revalidatePath('/home')
    revalidatePath('/posts/[id]', 'page')
  }
  if (parsed.data.targetType === 'job') {
    revalidatePath('/jobs')
    revalidatePath(`/jobs/${parsed.data.targetId}`)
  }
  if (parsed.data.targetType === 'event') {
    revalidatePath('/events')
    revalidatePath(`/events/${parsed.data.targetId}`)
  }
  if (parsed.data.targetType === 'course_review') {
    revalidatePath('/learn/courses/[slug]', 'page')
  }
  if (parsed.data.targetType === 'message') {
    revalidatePath('/messages', 'layout')
  }
  if (parsed.data.targetType === 'profile') {
    revalidatePath('/network')
    revalidatePath('/people/[slug]', 'page')
    revalidatePath('/admin/users')
    revalidatePath(`/admin/users/${parsed.data.targetId}`)
  }
  return { ok: true }
}
