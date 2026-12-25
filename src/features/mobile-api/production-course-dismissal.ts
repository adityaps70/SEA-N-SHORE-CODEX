import { incrementRankingMetric, signalsRepository } from '@/features/signals/repository'
import { createMobileCourseDismissal } from './course-dismissal'

/**
 * Bearer-bound: every call takes the id of the member behind the token. The website's server actions
 * (signals/actions.ts) are not imported: the plain repository they call is used directly, with the same rules.
 */
export const mobileCourseDismissal = createMobileCourseDismissal({
  dismiss: (viewerId, courseId) => signalsRepository.dismissSuggestion(viewerId, 'course', courseId),
  undo: (viewerId, courseId) => signalsRepository.undoDismissSuggestion(viewerId, 'course', courseId),
  countDismissal: () => { void incrementRankingMetric('suggest_course.dismissed') },
})
