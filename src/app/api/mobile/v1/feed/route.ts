import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileFeed } from '@/features/mobile-api/production-feed'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the signed-in member's home feed, page by page (features/mobile-api/feed.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileFeed.home(user, request))
