import { feedPreferences } from '@/features/feed/preferences'
import { createMobileFeedMode } from './feed-mode'

/** The website's own store for the feed switch, for the member behind the bearer token (no cookie session). */
export const mobileFeedMode = createMobileFeedMode({
  saveMode: (profileId, mode) => feedPreferences.setMode(profileId, mode),
})
