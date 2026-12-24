import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * H4 ("Seen"): the production wiring, through the real route, for a member signed in with a bearer token and no
 * website cookie session. The inbox and the thread read the other member's position for the bearer member only.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => { throw new AwsAuthenticationRequiredError('no cookie session') }
  return {
    AwsAuthenticationRequiredError,
    noCookie: vi.fn(async () => noCookie()),
    verifyMobileRequest: vi.fn(),
    messagingQueriesFor: vi.fn(),
    findOtherParticipantReadCursor: vi.fn(),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/messaging/queries', () => ({ messagingQueriesFor: mocks.messagingQueriesFor, hydratedMessagingMessageDto: vi.fn() }))
vi.mock('@/features/messaging/repository', () => ({ messagingRepository: { findOtherParticipantReadCursor: mocks.findOtherParticipantReadCursor } }))
vi.mock('@/features/messaging/recipient-queries', () => ({ getConversationPeerFor: vi.fn(async () => null) }))
vi.mock('@/features/messaging/recruiter-contact-queries', () => ({ getRecruiterContact: vi.fn(async () => null) }))
vi.mock('@/features/messaging/service', () => ({ createProductionMessagingService: () => ({}) }))
vi.mock('@/features/messaging/attachment-access', () => ({ createMessageAttachmentAccess: vi.fn() }))
vi.mock('@/features/messaging/media', () => ({
  createMessageAttachmentReadUrl: vi.fn(), createPendingMessageAttachmentUpload: vi.fn(), removeMessageAttachment: vi.fn(), verifyPendingMessageAttachment: vi.fn(),
}))
vi.mock('@/features/messaging/media-policy', () => ({ validateMessageAttachmentMetadata: vi.fn() }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const CONVERSATION = '44444444-4444-4444-8444-444444444444'
const MESSAGE = '55555555-5555-4555-8555-555555555555'
type Route = (request: Request, context: unknown) => Promise<Response>
const request = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })

describe('production "Seen" (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.messagingQueriesFor.mockReturnValue({
      getConversationThread: vi.fn(async () => ({ messages: [], nextCursor: null })),
      getConversationInbox: vi.fn(async () => [{
        conversationId: CONVERSATION, otherProfileId: 'other', otherName: 'Anna', otherHeadline: null, otherAvatarUrl: null, otherSlug: 'anna',
        lastMessageId: MESSAGE, lastMessageBody: 'Hi', lastMessageSenderId: USER.id, lastMessageAt: '2026-12-14T08:00:00.000Z',
        otherLastReadMessageId: MESSAGE, otherLastReadAt: '2026-12-14T08:00:00.000Z', unread: false,
      }]),
      getUnreadMessageCount: vi.fn(async () => 0),
    })
    mocks.findOtherParticipantReadCursor.mockResolvedValue({ lastReadMessageId: MESSAGE, lastReadAt: '2026-12-14T08:00:00.000Z' })
  })

  it('GET /messages/:id carries the other member’s read position, read for the member behind the bearer token', async () => {
    const { GET } = await import('@/app/api/mobile/v1/messages/[conversationId]/route') as unknown as { GET: Route }
    const response = await GET(request(`messages/${CONVERSATION}`), { params: Promise.resolve({ conversationId: CONVERSATION }) })
    expect(response.status).toBe(200)
    expect((await response.json()).conversation).toMatchObject({ otherReadUpTo: MESSAGE, otherReadAt: '2026-12-14T08:00:00.000Z' })
    expect(mocks.messagingQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.findOtherParticipantReadCursor).toHaveBeenCalledWith(CONVERSATION, USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /messages adds otherReadAt next to otherReadUpTo', async () => {
    const { GET } = await import('@/app/api/mobile/v1/messages/route') as unknown as { GET: Route }
    const body = await (await GET(request('messages'), undefined)).json()
    expect(body.conversations[0]).toMatchObject({ otherReadUpTo: MESSAGE, otherReadAt: '2026-12-14T08:00:00.000Z' })
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
