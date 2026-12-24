import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  get: vi.fn(async () => Response.json({ preferences: {} })),
  change: vi.fn(async () => Response.json({ key: 'k', value: true })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-privacy', () => ({ mobilePrivacy: { get: mocks.get, change: mocks.change } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (method: string) => new Request('https://seanshore.example/api/mobile/v1/settings/privacy', { method, headers: { authorization: 'Bearer t' } })

describe('mobile privacy settings route', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offers GET and POST only to a signed-in member, who is passed through', async () => {
    const route = await import('./route') as unknown as Record<string, Route | undefined>
    expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['GET', 'POST'])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await route.GET!(request('GET'), undefined)).status).toBe(401)
    expect((await route.POST!(request('POST'), undefined)).status).toBe(401)
    expect(mocks.get).not.toHaveBeenCalled()
    expect(mocks.change).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    await route.GET!(request('GET'), undefined)
    expect(mocks.get).toHaveBeenCalledWith(USER)
    await route.POST!(request('POST'), undefined)
    expect(mocks.change).toHaveBeenCalledWith(USER, expect.any(Request))
  })
})
