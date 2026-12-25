import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ verifyMobileRequest: vi.fn(), list: vi.fn(async () => Response.json({ verifications: [] })) }))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-verifications', () => ({ mobileVerifications: { list: mocks.list } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Module = Record<string, ((request: Request, params: unknown) => Promise<Response>) | undefined>
const request = () => new Request('https://seanshore.example/api/mobile/v1/settings/verifications', { headers: { authorization: 'Bearer t' } })

describe('mobile verifications route', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offers GET only', async () => {
    const route = await import('./route') as unknown as Module
    expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['GET'])
  })

  it('refuses a request without a signed-in member (401) before anything runs', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const route = await import('./route') as unknown as Module
    expect((await route.GET!(request(), undefined)).status).toBe(401)
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('passes the member on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const route = await import('./route') as unknown as Module
    await route.GET!(request(), undefined)
    expect(mocks.list).toHaveBeenCalledWith(USER)
  })
})
