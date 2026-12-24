import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  search: vi.fn(async () => Response.json({ members: [], organizations: [] })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-mentions', () => ({ mobileMentions: { search: mocks.search } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const request = () => new Request('https://seanshore.example/api/mobile/v1/mentions?q=a', { headers: { authorization: 'Bearer t' } })

describe('mobile mention search route (batch 6)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offers only GET, and only to a signed-in member', async () => {
    const route = await import('./route') as unknown as Record<string, Route | undefined>
    expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['GET'])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await route.GET!(request(), undefined)).status).toBe(401)
    expect(mocks.search).not.toHaveBeenCalled()

    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    expect((await route.GET!(request(), undefined)).status).toBe(200)
    expect(mocks.search).toHaveBeenCalledWith(USER, expect.any(Request))
  })
})
