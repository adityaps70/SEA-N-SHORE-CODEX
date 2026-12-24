import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileRecentSearches } from '@/features/mobile-api/production-recent-searches'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the member's recent searches, kept 90 days (features/mobile-api/recent-searches.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileRecentSearches.list(user))

/** Mobile app (API v1): remember a committed search, { query, resultCount, clickedKind? }. */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileRecentSearches.record(user, request))

/** Mobile app (API v1): Clear all. */
export const DELETE = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileRecentSearches.clear(user))
