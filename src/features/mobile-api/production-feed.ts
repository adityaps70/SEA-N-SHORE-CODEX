import { feedQueriesFor } from '@/features/feed/queries'
import { hashtagFromParam } from '@/features/hashtags/page-param'
import { getRelationshipStateFor } from '@/features/network/queries'
import { organizationWorkspaceRepository } from '@/features/organizations/workspace-repository'
import { profileQueriesFor } from '@/features/profiles/aws-queries'
import { getProfileNetworkSummary } from '@/features/profiles/profile-network-stats'
import { createMobileFeed } from './feed'
import { createMobileProfiles } from './profiles'
import { mobileVideoUrls } from './video-urls'

export const mobileFeed = createMobileFeed({
  feedQueriesFor,
  profileQueriesFor,
  videos: mobileVideoUrls,
  hashtagFromParam,
  organizationIdForSlug: async (slug) => {
    const workspace = await organizationWorkspaceRepository.getBySlug(slug)
    return workspace && !workspace.closure ? workspace.id : null
  },
})
export const mobileProfiles = createMobileProfiles({
  profileQueriesFor,
  // Batch 3: the viewer's connection state and the profile's counts, each for the member behind the token.
  relationshipFor: (user, targetId) => getRelationshipStateFor(user, targetId),
  networkSummary: (viewerId, profileId) => getProfileNetworkSummary(viewerId, profileId),
})
