import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePush } from '@/features/mobile-api/production-push'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the four push switches. */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobilePush.preferences(user))
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobilePush.setPreference(user, request))
