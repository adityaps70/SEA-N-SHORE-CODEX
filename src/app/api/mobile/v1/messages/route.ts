import { mobileBodyAction } from '@/features/mobile-api/http'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMessages } from '@/features/mobile-api/production-messages'
import { mobileShare } from '@/features/mobile-api/production-share'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the inbox and unread count (features/mobile-api/messages.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileMessages.inbox(user))

/**
 * Mobile app (API v1): send a text message ({ conversationId, clientMessageId, body, replyToMessageId? }), or send a
 * post to a connection ({ action: 'send_post', postId, recipientId, note? }, features/mobile-api/share.ts). This exact
 * path, with every id in the body, is the one the edge firewall exempts for message text: keep it that way.
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => {
  if (await mobileBodyAction(request) === 'send_post') return mobileShare.sendPost(user, request)
  return mobileMessages.send(user, request)
})
