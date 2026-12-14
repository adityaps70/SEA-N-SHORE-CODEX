import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMessages } from '@/features/mobile-api/production-messages'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ conversationId: string }> }

/** Mobile app (API v1): a page of a conversation (features/mobile-api/messages.ts). */
export const GET = withMobileAuth<Params>(verifyMobileRequest, async ({ user, request }, { params }) => (
  mobileMessages.thread(user, (await params).conversationId, request)
))

/** Mobile app (API v1): send a text message. */
export const POST = withMobileAuth<Params>(verifyMobileRequest, async ({ user, request }, { params }) => (
  mobileMessages.send(user, (await params).conversationId, request)
))

/** Mobile app (API v1): delete the conversation for this member only; the other member keeps it. */
export const DELETE = withMobileAuth<Params>(verifyMobileRequest, async ({ user }, { params }) => (
  mobileMessages.remove(user, (await params).conversationId)
))
