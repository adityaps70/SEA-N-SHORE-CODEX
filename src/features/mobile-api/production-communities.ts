import { communityCategoryRepository } from '@/features/community/category-repository'
import { communityRepository } from '@/features/community/repository'
import { CommunityServiceError, createCommunityService } from '@/features/community/service'
import { feedQueriesFor } from '@/features/feed/queries'
import { getSuggestedCommunitiesFor } from '@/features/ranking/suggestions'
import { query } from '@/lib/db/client'
import { createMediaImageSrc } from '@/lib/images/media-image-src'
import { createMobileCommunities } from './communities'
import { mobileVideoUrls } from './video-urls'

/**
 * The app's community service: the website's, except that Sea N Shore platform administrators get no administrator
 * powers through the app. The website decides those with the admin MFA of its cookie session, which an app request
 * never has; administration stays on the website.
 */
const service = createCommunityService({ canAccessPlatformAdmin: async () => false })

/** A stored community photo as a signed link (the website's own image link), or null when it can't be made. */
async function imageLink(path: string | null) {
  if (!path?.trim()) return null
  return createMediaImageSrc(path).catch(() => null)
}

export const mobileCommunities = createMobileCommunities({
  repository: communityRepository,
  categories: communityCategoryRepository,
  service: {
    joinGroup: (viewerId, groupId) => service.joinGroup(viewerId, groupId),
    leaveGroup: (viewerId, groupId) => service.leaveGroup(viewerId, groupId),
    suggestGroups: (viewerId) => service.suggestGroups(viewerId),
  },
  suggestedFor: (user, limit) => getSuggestedCommunitiesFor(user, limit),
  serviceErrorCode: (error) => error instanceof CommunityServiceError ? error.code : null,
  feedQueriesFor,
  videos: mobileVideoUrls,
  // The same rows app/api/community-media reads for a signed-in member.
  async imageUrls(groupIds) {
    const rows = await query<{ id: string; cover_path: string | null; icon_path: string | null }>(
      'select id, cover_path, icon_path from public.community_groups where id = any($1::uuid[])',
      [groupIds],
    )
    const entries = await Promise.all(rows.map(async (row) => [row.id, {
      coverUrl: await imageLink(row.cover_path),
      iconUrl: await imageLink(row.icon_path),
    }] as const))
    return new Map(entries)
  },
})
