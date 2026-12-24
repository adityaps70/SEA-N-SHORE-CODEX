import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePush } from '@/features/mobile-api/production-push'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): this phone allowed notifications (features/mobile-api/push.ts). */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobilePush.register(user, request))
