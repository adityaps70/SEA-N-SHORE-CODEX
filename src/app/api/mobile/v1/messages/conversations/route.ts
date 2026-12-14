import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMessages } from '@/features/mobile-api/production-messages'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): open (or reuse) the conversation with a member ({ targetProfileId }). */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileMessages.start(user, request))
