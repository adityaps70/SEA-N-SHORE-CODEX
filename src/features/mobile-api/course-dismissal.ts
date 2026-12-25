import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1), 25 Dec: the X on a "Recommended for you" course, and its Undo. The website's
 * DismissibleSuggestion with kind "course" (features/ranking/components/dismissible-suggestion.tsx on /learn, through
 * signals/actions.ts: dismissSuggestionAction / undoDismissSuggestionAction): the dismissal is stored for 180 days, on
 * the website too, and the recommendations (getRecommendedCourses: marketplaceRepository.listCourseCandidates) leave
 * the course out from then on, so the app's `recommended` (GET /learn/courses) does as well.
 *
 * POST   /learn/recommended/:courseId/dismiss   → { courseId, dismissed: true }
 * DELETE /learn/recommended/:courseId/dismiss   → { courseId, dismissed: false }   (Undo)
 *
 * No body and no free text. As on the website, any course id is accepted (a dismissal only ever hides).
 */
export type MobileCourseDismissalDependencies = {
  /** The website's dismissal, kind 'course' (signalsRepository.dismissSuggestion), for the member's id. */
  dismiss: (viewerId: string, courseId: string) => Promise<void>
  undo: (viewerId: string, courseId: string) => Promise<void>
  /** Fire-and-forget metric the website counts after a dismissal ('suggest_course.dismissed'). */
  countDismissal: () => void
}

const uuid = z.string().uuid()
const INVALID = 'Invalid suggestion.'

export function createMobileCourseDismissal(deps: MobileCourseDismissalDependencies) {
  return {
    async dismiss(user: AwsVerifiedUser, courseId: string) {
      if (!uuid.safeParse(courseId).success) return mobileError(400, 'invalid_request', INVALID)
      try {
        await deps.dismiss(user.id, courseId)
      } catch {
        return mobileError(500, 'server_error', 'We could not hide this suggestion. Please try again.')
      }
      deps.countDismissal()
      return mobileJson({ courseId, dismissed: true })
    },

    async undo(user: AwsVerifiedUser, courseId: string) {
      if (!uuid.safeParse(courseId).success) return mobileError(400, 'invalid_request', INVALID)
      try {
        await deps.undo(user.id, courseId)
      } catch {
        return mobileError(500, 'server_error', 'We could not undo that. Please try again.')
      }
      return mobileJson({ courseId, dismissed: false })
    },
  }
}
