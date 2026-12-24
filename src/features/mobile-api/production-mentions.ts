import { searchMentionCandidatesWith } from '@/features/feed/mention-candidates'
import { profileQueriesFor } from '@/features/profiles/aws-queries'
import { createMobileMentions } from './mentions'

/** Mobile app (API v1): the website's mention search, with the people search of the member behind the bearer token. */
export const mobileMentions = createMobileMentions({
  searchFor: (user) => {
    const profiles = profileQueriesFor(user)
    return (query) => searchMentionCandidatesWith((limit, search) => profiles.getAwsNetworkProfiles(limit, search), query)
  },
})
