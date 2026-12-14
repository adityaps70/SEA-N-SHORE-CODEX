import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMessages } from '@/features/mobile-api/production-messages'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): a short-lived link to a message attachment, for a participant of its conversation. */
export const GET = withMobileAuth<{ params: Promise<{ messageId: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => (
  mobileMessages.attachment(user, (await params).messageId, request)
))
