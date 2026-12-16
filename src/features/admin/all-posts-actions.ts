'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { AwsAuthenticationRequiredError, requireAwsUser } from '@/features/auth/aws-queries'
import { firstPlainIssue } from '@/lib/validation/plain-messages'
import { allPostsRepository } from './all-posts/repository'
import { ADMIN_MFA_REQUIRED_MESSAGE, adminActionMfaMissing } from './mfa-gate'
import { adminRepository } from './repository'

/**
 * Admin › All posts › Remove. The reason is the Moderation note (required, up to 4,000 characters): it becomes the
 * post's deletion reason and is written to moderation_actions and the audit log, exactly as when Moderation removes a
 * reported post (adminRepository.moderateContent, the same transaction). The post then sits in Admin › Deleted
 * content for 30 days, where it can be restored.
 */
const removeSchema = z.object({
  postId: z.string().uuid(),
  reason: z.preprocess(
    (value) => {
      if (typeof value !== 'string') return null
      const normalized = value.trim()
      return normalized || null
    },
    z.string().max(4000).nullable(),
  ),
}).superRefine((value, context) => {
  if (!value.reason) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['reason'], message: 'Add a moderation note for this action.' })
  }
})

export type AllPostsActionResult = { ok: true } | { ok: false; error: string }

const FORBIDDEN = 'You do not have permission to remove posts here.'

function removeError(code: string) {
  if (code === 'admin_forbidden') return FORBIDDEN
  if (code === 'moderation_out_of_scope') return 'This post is not in your countries. A Sea N Shore administrator handles it.'
  if (code === 'moderation_target_not_found') return 'This post is no longer available.'
  if (code === 'all_posts_already_removed') return 'This post has already been removed. It is in Deleted content.'
  return 'The post could not be removed. Please try again.'
}

export async function removePostFromAllPosts(input: { postId: string; reason: string }): Promise<AllPostsActionResult> {
  const parsed = removeSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: firstPlainIssue(parsed.error, 'Invalid request.') }

  let userId: string
  try {
    userId = (await requireAwsUser()).id
  } catch (error) {
    if (error instanceof AwsAuthenticationRequiredError) return { ok: false, error: 'Your session has expired. Sign in again and retry.' }
    throw error
  }
  // Permission first (who may act, all-posts/access.ts), then the admin authenticator check; the repository checks
  // both the permission and the post's country again inside the removal transaction.
  try {
    await allPostsRepository.requireAccess(userId, 'act')
  } catch (error) {
    return { ok: false, error: removeError(error instanceof Error ? error.message : '') }
  }
  if (await adminActionMfaMissing(userId)) return { ok: false, error: ADMIN_MFA_REQUIRED_MESSAGE }

  try {
    await adminRepository.moderateContent(
      userId,
      { targetType: 'post', targetId: parsed.data.postId, action: 'remove', note: parsed.data.reason },
      { via: 'all_posts' },
    )
  } catch (error) {
    return { ok: false, error: removeError(error instanceof Error ? error.message : '') }
  }

  revalidatePath('/admin')
  revalidatePath('/admin/posts')
  revalidatePath('/admin/moderation')
  revalidatePath('/admin/deleted-content')
  revalidatePath('/home')
  revalidatePath('/posts/[id]', 'page')
  return { ok: true }
}
