import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMessages } from '@/features/mobile-api/production-messages'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): set or clear the member's emoji reaction to a message, { emoji | null } (features/mobile-api/messages.ts). */
export const POST = withMobileAuth<{ params: Promise<{ messageId: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { messageId } = await params
  return mobileMessages.react(user, messageId, request)
})
