import { messagingRepository } from '@/features/messaging/repository'
import { mobileError, mobileJson, readMobileJsonBody } from '@/features/mobile-api/http'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'
import { createTypingToken } from '@/features/realtime/typing-token'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * Mobile app (API v1): the typing pass, as POST /api/realtime/typing-token gives the website. Only for a member of
 * the conversation, bound to its other participant; the realtime Lambda drops typing signals without one.
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => {
  const body = await readMobileJsonBody(request)
  if (!body.ok) return body.response
  const value = body.body as { conversationId?: unknown } | null
  const conversationId = typeof value?.conversationId === 'string' ? value.conversationId : ''
  if (!UUID_RE.test(conversationId)) return mobileError(400, 'invalid_request', 'Invalid conversation.')

  const targetProfileId = await messagingRepository.findOtherParticipantId(conversationId, user.id)
  if (!targetProfileId) return mobileError(404, 'not_found', 'This conversation isn’t available.')

  const issued = createTypingToken({ actorId: user.id, conversationId, targetProfileId })
  if (!issued) return mobileError(503, 'temporarily_unavailable', 'Typing is unavailable right now.')

  return mobileJson({ conversationId, targetProfileId, ...issued })
})
