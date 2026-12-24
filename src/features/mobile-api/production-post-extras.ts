import { feedQueriesFor } from '@/features/feed/queries'
import { incrementRankingMetric, signalsRepository } from '@/features/signals/repository'
import { createMobilePostExtras } from './post-extras'

/**
 * Bearer-bound: feed reads through feedQueriesFor(user), and the website's feedback record called with that member's
 * id. The website's server action (signals/actions feedFeedbackAction) is not imported: it reads the cookie session.
 */
export const mobilePostExtras = createMobilePostExtras({
  feedQueriesFor,
  recordFeedback: (viewerId, postId, kind) => signalsRepository.recordFeedFeedback(viewerId, postId, kind),
  countMetric: (metric) => { void incrementRankingMetric(metric) },
})
