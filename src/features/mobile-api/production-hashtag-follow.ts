import { accessRepository } from '@/features/access/repository'
import { hashtagFromParam } from '@/features/hashtags/page-param'
import { hashtagRepository } from '@/features/hashtags/repository'
import { createMobileHashtagFollow } from './hashtag-follow'

export const mobileHashtagFollow = createMobileHashtagFollow({
  hashtagFromParam,
  accountActive: async (profileId) => (await accessRepository.getAccessContext(profileId)).accountActive,
  isFollowing: (profileId, tag) => hashtagRepository.isFollowingHashtag(profileId, tag),
  follow: (profileId, tag) => hashtagRepository.followHashtag(profileId, tag),
  unfollow: (profileId, tag) => hashtagRepository.unfollowHashtag(profileId, tag),
  summary: (tag) => hashtagRepository.getHashtagSummary(tag),
})
