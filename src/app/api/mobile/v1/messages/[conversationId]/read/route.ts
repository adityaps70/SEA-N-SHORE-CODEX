import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMessages } from '@/features/mobile-api/production-messages'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): mark a conversation read up to a message. */
export const POST = withMobileAuth<{ params: Promise<{ conversationId: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => (
  mobileMessages.read(user, (await params).conversationId, request)
))
