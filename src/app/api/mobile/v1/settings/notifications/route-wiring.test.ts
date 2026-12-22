import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  get: vi.fn(async () => Response.json({})),
  update: vi.fn(async () => Response.json({})),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-email-settings', () => ({ mobileEmailSettings: { get: mocks.get, update: mocks.update } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Module = Record<string, ((request: Request, params: unknown) => Promise<Response>) | undefined>
const request = (method = 'GET') => new Request('https://seanshore.example/api/mobile/v1/settings/notifications', { method, headers: { authorization: 'Bearer t' } })

describe('mobile email settings route', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offers GET and POST only', async () => {
    const route = await import('./route') as unknown as Module
    expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(['GET', 'POST'])
  })

  it('refuses a request without a signed-in member (401) before anything runs', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const route = await import('./route') as unknown as Module
    expect((await route.GET!(request(), undefined)).status).toBe(401)
    expect((await route.POST!(request('POST'), undefined)).status).toBe(401)
    expect(mocks.get).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('passes the member and the request on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const route = await import('./route') as unknown as Module
    await route.GET!(request(), undefined)
    expect(mocks.get).toHaveBeenCalledWith(USER)
    const change = request('POST')
    await route.POST!(change, undefined)
    expect(mocks.update).toHaveBeenCalledWith(USER, change)
  })
})
