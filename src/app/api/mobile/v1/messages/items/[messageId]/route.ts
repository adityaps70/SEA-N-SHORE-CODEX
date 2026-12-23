import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMessages } from '@/features/mobile-api/production-messages'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): delete a message the member sent, for everyone (features/mobile-api/messages.ts). */
export const DELETE = withMobileAuth<{ params: Promise<{ messageId: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { messageId } = await params
  return mobileMessages.deleteMessage(user, messageId)
})
