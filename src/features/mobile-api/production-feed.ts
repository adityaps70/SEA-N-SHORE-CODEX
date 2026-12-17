import { feedQueriesFor } from '@/features/feed/queries'
import { hashtagFromParam } from '@/features/hashtags/page-param'
import { profileQueriesFor } from '@/features/profiles/aws-queries'
import { createMobileFeed } from './feed'
import { createMobileProfiles } from './profiles'
import { mobileVideoUrls } from './video-urls'

export const mobileFeed = createMobileFeed({ feedQueriesFor, profileQueriesFor, videos: mobileVideoUrls, hashtagFromParam })
export const mobileProfiles = createMobileProfiles({ profileQueriesFor })
