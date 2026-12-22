import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileShare } from '@/features/mobile-api/production-share'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the connections a post can be sent to, `?q=` to search (features/mobile-api/share.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileShare.recipients(user, request))
