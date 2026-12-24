import { communityRepository } from '@/features/community/repository'
import { hashtagRepository } from '@/features/hashtags/repository'
import { profileQueriesFor } from '@/features/profiles/aws-queries'
import { getProfileNetworkListIds, getProfileNetworkSummary } from '@/features/profiles/profile-network-stats'
import { incrementRankingMetric, signalsRepository } from '@/features/signals/repository'
import { createMediaImageSrc } from '@/lib/images/media-image-src'
import { createMobileExtraRoutes } from './extra-routes'

/**
 * Bearer-bound: the profile reads are for the member behind the token (profileQueriesFor(user)), and every repository
 * and service call takes that member's id. The website's server actions (signals/actions, hashtags/actions) are not
 * imported: the plain repositories they call are used directly, with the same rules.
 */
export const mobileExtraRoutes = createMobileExtraRoutes({
  getCommunity: (viewerId, slug) => communityRepository.getBySlug(viewerId, slug),
  listCommunityMembers: (groupId, options) => communityRepository.listMembers(groupId, options),
  avatarUrl: (path) => createMediaImageSrc(path),
  dismissSuggestion: (viewerId, targetId) => signalsRepository.dismissSuggestion(viewerId, 'person', targetId),
  undoDismissSuggestion: (viewerId, targetId) => signalsRepository.undoDismissSuggestion(viewerId, 'person', targetId),
  countDismissal: () => { void incrementRankingMetric('pymk.dismissed') },
  getProfileBySlug: (user, slug) => profileQueriesFor(user).getAwsPublicProfileBySlug(slug),
  getProfilesByIds: (user, ids) => profileQueriesFor(user).getAwsPublicProfilesByIds(ids),
  getNetworkSummary: (viewerId, profileId) => getProfileNetworkSummary(viewerId, profileId),
  getNetworkListIds: (viewerId, profileId, list) => getProfileNetworkListIds(viewerId, profileId, list),
  searchHashtags: (query) => hashtagRepository.searchHashtags(query),
})
