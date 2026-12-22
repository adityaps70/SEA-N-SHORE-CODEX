import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  upload: vi.fn(async () => Response.json({ upload: {} })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-messages', () => ({ mobileMessages: { upload: mocks.upload } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const request = () => new Request('https://seanshore.example/api/mobile/v1/messages/attachments', { method: 'POST', headers: { authorization: 'Bearer t' } })

describe('POST /api/mobile/v1/messages/attachments', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('is POST only, for a signed-in member, who is passed through', async () => {
    const route = await import('./route') as unknown as Record<string, Route | undefined>
    expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['POST'])
    mocks.verifyMobileRequest.mockResolvedValueOnce({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await route.POST!(request(), undefined)).status).toBe(401)
    expect(mocks.upload).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValueOnce({ user: USER, sessionRevoked: false, tokenPresent: true })
    await route.POST!(request(), undefined)
    expect(mocks.upload).toHaveBeenCalledWith(USER, expect.any(Request))
  })
})
