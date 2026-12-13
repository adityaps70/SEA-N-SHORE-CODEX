import { feedQueriesFor } from '@/features/feed/queries'
import { profileQueriesFor } from '@/features/profiles/aws-queries'
import { createMobileFeed } from './feed'
import { createMobileProfiles } from './profiles'

export const mobileFeed = createMobileFeed({ feedQueriesFor, profileQueriesFor })
export const mobileProfiles = createMobileProfiles({ profileQueriesFor })
