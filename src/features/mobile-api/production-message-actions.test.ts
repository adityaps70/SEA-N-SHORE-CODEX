import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 3 (message edit, react, delete): the production wiring (features/mobile-api/production-messages.ts), through
 * the real routes, for a member signed in with a bearer token and no website cookie session. The website's own server
 * actions (features/messaging/actions.ts) find the member from cookies; here every cookie-bound read throws, as it
 * would for an app request, so a route that touched one would fail.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => { throw new AwsAuthenticationRequiredError('no cookie session') }
  return {
    AwsAuthenticationRequiredError,
    noCookie: vi.fn(async () => noCookie()),
    verifyMobileRequest: vi.fn(),
    editMessage: vi.fn(),
    setMessageReaction: vi.fn(async () => true),
    deleteMessage: vi.fn(),
    findMessage: vi.fn(),
    removeMessageAttachment: vi.fn(async () => undefined),
    hydrate: vi.fn(),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
// The other actions on POST /messages have their own tests.
vi.mock('@/features/mobile-api/production-share', () => ({ mobileShare: { sendPost: vi.fn(), repost: vi.fn(), recipients: vi.fn() } }))
vi.mock('@/features/messaging/service', () => ({
  createProductionMessagingService: () => ({
    editMessage: mocks.editMessage,
    setMessageReaction: mocks.setMessageReaction,
    deleteMessage: mocks.deleteMessage,
    sendMessage: mocks.noCookie,
  }),
}))
vi.mock('@/features/messaging/repository', () => ({
  messagingRepository: { findMessageAccessibleToParticipant: mocks.findMessage, countUnreadMessages: vi.fn(async () => 0) },
}))
vi.mock('@/features/messaging/queries', () => ({ hydratedMessagingMessageDto: mocks.hydrate, messagingQueriesFor: vi.fn() }))
vi.mock('@/features/messaging/media', () => ({
  createMessageAttachmentReadUrl: vi.fn(),
  createPendingMessageAttachmentUpload: vi.fn(),
  removeMessageAttachment: mocks.removeMessageAttachment,
  verifyPendingMessageAttachment: vi.fn(),
}))
vi.mock('@/features/messaging/recipient-queries', () => ({ getConversationPeerFor: vi.fn(), getConversationPeer: mocks.noCookie }))
vi.mock('@/features/messaging/recruiter-contact-queries', () => ({ getRecruiterContact: vi.fn() }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const MESSAGE = '00000000-0000-4000-8000-0000000000a1'
const CONVERSATION = '00000000-0000-4000-8000-0000000000c1'
const dto = (overrides: Record<string, unknown> = {}) => ({
  id: MESSAGE, conversationId: CONVERSATION, senderProfileId: USER.id, clientMessageId: MESSAGE, body: 'Edited',
  createdAt: '2026-12-22T08:00:00.000Z', editedAt: '2026-12-22T08:01:00.000Z', deletedAt: null, replyTo: null, attachment: null, reactions: [],
  ...overrides,
})
type Route = (request: Request, context: unknown) => Promise<Response>
const request = (path: string, method: string, body?: unknown) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const params = (messageId: string) => ({ params: Promise.resolve({ messageId }) })

describe('production message edit, react and delete (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.editMessage.mockResolvedValue({ id: MESSAGE })
    mocks.findMessage.mockResolvedValue({ id: MESSAGE })
    mocks.hydrate.mockResolvedValue(dto())
    mocks.deleteMessage.mockResolvedValue({ conversationId: CONVERSATION, attachmentStoragePath: 'messages/x/y/file.pdf' })
  })

  it('POST /messages { action: edit } edits as the member behind the bearer token', async () => {
    const { POST } = await import('@/app/api/mobile/v1/messages/route') as unknown as { POST: Route }
    const response = await POST(request('messages', 'POST', { action: 'edit', messageId: MESSAGE, body: 'Edited' }), undefined)
    expect(response.status).toBe(200)
    expect(mocks.editMessage).toHaveBeenCalledWith(USER.id, { messageId: MESSAGE, body: 'Edited' })
    expect((await response.json()).message).toMatchObject({ id: MESSAGE, body: 'Edited', fromViewer: true })
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST /messages/items/:id/reaction reacts as the bearer member and reads the message for them', async () => {
    const { POST } = await import('@/app/api/mobile/v1/messages/items/[messageId]/reaction/route') as unknown as { POST: Route }
    const response = await POST(request(`messages/items/${MESSAGE}/reaction`, 'POST', { emoji: '👍' }), params(MESSAGE))
    expect(response.status).toBe(200)
    expect(mocks.setMessageReaction).toHaveBeenCalledWith(USER.id, MESSAGE, '👍')
    expect(mocks.findMessage).toHaveBeenCalledWith(USER.id, MESSAGE)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('DELETE /messages/items/:id deletes as the bearer member and removes the file', async () => {
    const { DELETE } = await import('@/app/api/mobile/v1/messages/items/[messageId]/route') as unknown as { DELETE: Route }
    const response = await DELETE(request(`messages/items/${MESSAGE}`, 'DELETE'), params(MESSAGE))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ messageId: MESSAGE, conversationId: CONVERSATION })
    expect(mocks.deleteMessage).toHaveBeenCalledWith(USER.id, MESSAGE)
    expect(mocks.removeMessageAttachment).toHaveBeenCalledWith('messages/x/y/file.pdf')
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('refuses a request without a signed-in member before touching any message', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const { DELETE } = await import('@/app/api/mobile/v1/messages/items/[messageId]/route') as unknown as { DELETE: Route }
    expect((await DELETE(request(`messages/items/${MESSAGE}`, 'DELETE'), params(MESSAGE))).status).toBe(401)
    expect(mocks.deleteMessage).not.toHaveBeenCalled()
  })
})
