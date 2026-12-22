import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const PROFILE_ID = '11111111-1111-4111-8111-111111111111'
const WEBSOCKET_URL = 'wss://example.execute-api.ap-south-1.amazonaws.com/staging'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  createRealtimeTicketCodec: vi.fn(),
  issue: vi.fn(),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))
vi.mock('@/features/realtime/ticket', () => ({ createRealtimeTicketCodec: mocks.createRealtimeTicketCodec }))

async function post(authorization?: string) {
  const routePath = './route'
  const { POST } = await import(routePath) as { POST: (request: Request, params: unknown) => Promise<Response> }
  const headers = authorization ? { authorization } : undefined
  return POST(new Request('https://seanshore.net/api/mobile/v1/realtime/ticket', { method: 'POST', headers }), undefined)
}

describe('POST /api/mobile/v1/realtime/ticket', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    process.env.REALTIME_TICKET_SECRET = '0123456789abcdef0123456789abcdef'
    process.env.REALTIME_WEBSOCKET_URL = `${WEBSOCKET_URL}/`
    mocks.issue.mockReturnValue({ ticket: 'payload.signature', expiresAt: '2027-01-05T09:31:00.000Z' })
    mocks.createRealtimeTicketCodec.mockReturnValue({ issue: mocks.issue })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('gives the signed-in member a 60-second pass for their own profile, as the website gets it', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: { id: PROFILE_ID, cognitoSub: 'sub-1', email: null }, sessionRevoked: false, tokenPresent: true })

    const response = await post('Bearer a.b.c')

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ ticket: 'payload.signature', expiresAt: '2027-01-05T09:31:00.000Z', webSocketUrl: WEBSOCKET_URL })
    expect(mocks.createRealtimeTicketCodec).toHaveBeenCalledWith({ secret: process.env.REALTIME_TICKET_SECRET, audience: 'sea-n-shore-realtime', ttlSeconds: 60 })
    expect(mocks.issue).toHaveBeenCalledWith({ profileId: PROFILE_ID, now: expect.any(Date) })
  })

  it('issues nothing without a valid app sign-in', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const response = await post()
    expect(response.status).toBe(401)
    expect((await response.json()).error.code).toBe('auth_required')

    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: true, tokenPresent: true })
    expect((await (await post('Bearer a.b.c')).json()).error.code).toBe('session_revoked')
    expect(mocks.issue).not.toHaveBeenCalled()
  })

  it('answers a plain server error, never the configuration detail, when realtime is not set up', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: { id: PROFILE_ID, cognitoSub: 'sub-1', email: null }, sessionRevoked: false, tokenPresent: true })
    delete process.env.REALTIME_TICKET_SECRET

    const response = await post('Bearer a.b.c')

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: { code: 'server_error', message: 'Something went wrong. Try again.' } })
    expect(mocks.issue).not.toHaveBeenCalled()
  })
})
