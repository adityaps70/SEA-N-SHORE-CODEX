import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifyTypingToken } from '@/features/realtime/typing-token'

const ME = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const CONVERSATION = '33333333-3333-4333-8333-333333333333'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  findOtherParticipantId: vi.fn(),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))
vi.mock('@/features/messaging/repository', () => ({ messagingRepository: { findOtherParticipantId: mocks.findOtherParticipantId } }))

async function post(body: unknown, authorization = 'Bearer a.b.c') {
  const routePath = './route'
  const { POST } = await import(routePath) as { POST: (request: Request, params: unknown) => Promise<Response> }
  return POST(new Request('https://seanshore.net/api/mobile/v1/realtime/typing-token', {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }), undefined)
}

describe('POST /api/mobile/v1/realtime/typing-token', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    process.env.REALTIME_TICKET_SECRET = '0123456789abcdef0123456789abcdef'
    mocks.verifyMobileRequest.mockResolvedValue({ user: { id: ME, cognitoSub: 'sub-1', email: null }, sessionRevoked: false, tokenPresent: true })
    mocks.findOtherParticipantId.mockResolvedValue(OTHER)
  })

  afterEach(() => {
    delete process.env.REALTIME_TICKET_SECRET
  })

  it('gives a member of the conversation a typing pass bound to the other participant, as the website gets it', async () => {
    const response = await post({ conversationId: CONVERSATION })

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const json = await response.json() as { conversationId: string; targetProfileId: string; token: string; expiresAt: number }
    expect(json).toMatchObject({ conversationId: CONVERSATION, targetProfileId: OTHER })
    expect(mocks.findOtherParticipantId).toHaveBeenCalledWith(CONVERSATION, ME)
    expect(verifyTypingToken(json.token, { actorId: ME, conversationId: CONVERSATION, targetProfileId: OTHER })).toBe(true)
    expect(verifyTypingToken(json.token, { actorId: OTHER, conversationId: CONVERSATION, targetProfileId: ME })).toBe(false)
  })

  it('refuses a bad conversation id, and a conversation the member is not in', async () => {
    expect((await post({ conversationId: 'not-a-uuid' })).status).toBe(400)
    expect((await post({})).status).toBe(400)
    expect(mocks.findOtherParticipantId).not.toHaveBeenCalled()

    mocks.findOtherParticipantId.mockResolvedValue(null)
    const response = await post({ conversationId: CONVERSATION })
    expect(response.status).toBe(404)
    expect((await response.json()).error.code).toBe('not_found')
  })

  it('says typing is unavailable when realtime is not set up, and needs an app sign-in', async () => {
    delete process.env.REALTIME_TICKET_SECRET
    const unavailable = await post({ conversationId: CONVERSATION })
    expect(unavailable.status).toBe(503)
    expect((await unavailable.json()).error.code).toBe('temporarily_unavailable')

    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await post({ conversationId: CONVERSATION }, '')).status).toBe(401)
  })
})
