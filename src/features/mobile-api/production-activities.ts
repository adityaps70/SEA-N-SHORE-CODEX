import { feedQueriesFor } from '@/features/feed/queries'
import { profileQueriesFor } from '@/features/profiles/aws-queries'
import { createMobileActivities } from './activities'
import { mobileVideoUrls } from './video-urls'

/**
 * My Activities for the member behind the bearer token: feed reads through feedQueriesFor(user) and the profile check
 * through profileQueriesFor(user). Never the website's cookie-bound reads (getMyActivityPosts and the rest).
 */
export const mobileActivities = createMobileActivities({
  feedQueriesFor,
  videos: mobileVideoUrls,
  hasProfile: async (user) => Boolean(await profileQueriesFor(user).getAwsOwnProfile()),
})
