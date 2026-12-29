'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { ADMIN_MFA_REQUIRED_MESSAGE, adminActionMfaMissing } from '@/features/admin/mfa-gate'
import { clearOrganizationPublicPage } from '@/features/organizations/public-page-refresh'
import { publicReviewRepository, PublicReviewError, type PublicReviewDecision } from './public-review-repository'

/**
 * Private training 3c: Sea N Shore's decision on a request to make a staff-only course public. Platform
 * administrators only; the repository checks the role again inside the write.
 */

export type PublicReviewActionResult = { ok: true; message: string } | { ok: false; error: string }

const input = z.object({
  courseId: z.string().uuid(),
  decision: z.enum(['approve', 'decline']),
  reason: z.preprocess((value) => {
    if (typeof value !== 'string') return null
    return value.trim() || null
  }, z.string().max(2000, 'Keep the reason under 2,000 characters.').nullable()),
})

function errorCopy(error: unknown) {
  if (error instanceof PublicReviewError) {
    if (error.code === 'admin_forbidden') return 'Only a Sea N Shore platform administrator can decide this.'
    if (error.code === 'course_not_found') return 'This course could not be found.'
    return 'This request was already decided or cancelled. Reload the page to see the current list.'
  }
  return 'The decision could not be saved. Please try again.'
}

export async function decideCoursePublicReview(
  courseId: string,
  decision: PublicReviewDecision,
  reason: string | null = null,
): Promise<PublicReviewActionResult> {
  const parsed = input.safeParse({ courseId, decision, reason })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return { ok: false, error: issue?.path[0] === 'reason' ? issue.message : 'Invalid request.' }
  }
  const user = await requireAwsUser()
  if (await adminActionMfaMissing(user.id)) return { ok: false, error: ADMIN_MFA_REQUIRED_MESSAGE }
  try {
    await publicReviewRepository.decide(user.id, parsed.data.courseId, parsed.data.decision, parsed.data.reason)
    try {
      revalidatePath('/admin/learning/courses')
      revalidatePath('/learn')
      revalidatePath('/learn/studio')
      revalidatePath(`/learn/studio/courses/${parsed.data.courseId}/edit`)
    } catch {
      // Best effort.
    }
    if (parsed.data.decision === 'approve') {
      // A public course shows on its organization's public page.
      void clearOrganizationPublicPage({ courseId: parsed.data.courseId })
      return { ok: true, message: 'Approved. The course is public now.' }
    }
    return { ok: true, message: 'Declined. The course stays staff only.' }
  } catch (error) {
    return { ok: false, error: errorCopy(error) }
  }
}
