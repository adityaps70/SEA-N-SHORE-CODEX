import { feedQueriesFor } from '@/features/feed/queries'
import { hashtagFromParam } from '@/features/hashtags/page-param'
import { organizationWorkspaceRepository } from '@/features/organizations/workspace-repository'
import { profileQueriesFor } from '@/features/profiles/aws-queries'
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
export const mobileProfiles = createMobileProfiles({ profileQueriesFor })
