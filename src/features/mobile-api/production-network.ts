import { networkMemberActions } from '@/features/network/member-actions'
import { getNetworkHubFor, getPeopleSuggestionsFor } from '@/features/network/queries'
import { isRankingEnabled } from '@/features/ranking/switches'
import { createMobileNetwork } from './network'

export const mobileNetwork = createMobileNetwork({
  getNetworkHubFor,
  actions: networkMemberActions,
  // H1: the website's grouped Discover, with the member-taking switch (not the cookie-bound isPeopleRankingEnabled).
  grouping: {
    enabled: (profileId) => isRankingEnabled('people', profileId),
    suggestions: (user, limit, section) => getPeopleSuggestionsFor(user, limit, section),
  },
})
