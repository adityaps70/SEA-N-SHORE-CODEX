import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMessages } from '@/features/mobile-api/production-messages'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the inbox and unread count (features/mobile-api/messages.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileMessages.inbox(user))

/**
 * Mobile app (API v1): send a text message ({ conversationId, clientMessageId, body, replyToMessageId? }). This exact
 * path, with every id in the body, is the one the edge firewall exempts for message text: keep it that way.
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileMessages.send(user, request))
