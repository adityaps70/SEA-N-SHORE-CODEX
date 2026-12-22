import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileFeedMode } from '@/features/mobile-api/production-feed-mode'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): save "Top for you" or "Recent", { mode } (features/mobile-api/feed-mode.ts). */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileFeedMode.setMode(user, request))
