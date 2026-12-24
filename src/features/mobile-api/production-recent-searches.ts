import { isRankingEnabled } from '@/features/ranking/switches'
import { searchLog } from '@/features/search/search-log'
import { createMobileRecentSearches } from './recent-searches'

export const mobileRecentSearches = createMobileRecentSearches({
  searchEnabled: (profileId) => isRankingEnabled('search', profileId),
  recent: (viewerId) => searchLog.recent(viewerId),
  clear: (viewerId) => searchLog.clear(viewerId),
  record: (viewerId, query, entry) => searchLog.record(viewerId, query, entry),
})
