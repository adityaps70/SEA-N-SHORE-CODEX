import { networkRepository } from '@/features/network/repository'
import type { BlockedAmong } from './course-review-visibility'

/** The network repository's read-only block lookup, as messaging and the app's reviews use it. No row counts as blocked. */
export const blockedReviewersAmong: BlockedAmong = async (viewerId, profileIds) => {
  const access = await networkRepository.loadMessageAccess(viewerId, profileIds)
  return new Set(profileIds.filter((id) => access.get(id)?.blocked !== false))
}
