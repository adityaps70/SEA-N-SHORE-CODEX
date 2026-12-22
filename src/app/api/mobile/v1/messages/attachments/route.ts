import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMessages } from '@/features/mobile-api/production-messages'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): a short-lived link to upload a message attachment to, for a participant of the conversation. */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileMessages.upload(user, request))
