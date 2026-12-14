import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileNetwork } from '@/features/mobile-api/production-network'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): connect, accept, decline, withdraw, remove, follow, unfollow, block, unblock. */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileNetwork.act(user, request))
