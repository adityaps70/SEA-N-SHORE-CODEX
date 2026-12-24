import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  bySlug: vi.fn(async () => Response.json({ profile: {}, relationship: null, network: null })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-profiles', () => ({ mobileProfiles: { bySlug: mocks.bySlug } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const request = new Request('https://seanshore.example/api/mobile/v1/profiles/placeholder.member', { headers: { authorization: 'Bearer t' } })
const params = { params: Promise.resolve({ slug: 'placeholder.member' }) }

describe('mobile profile route', () => {
  beforeEach(() => vi.clearAllMocks())

  it('offers GET only, and passes the member and slug through', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const route = await import('./route') as unknown as Record<string, Route | undefined>
    expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['GET'])
    await route.GET!(request, params)
    expect(mocks.bySlug).toHaveBeenCalledWith(USER, 'placeholder.member')
  })

  it('refuses a request without a signed-in member (401) before reading anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const route = await import('./route') as unknown as Record<string, Route | undefined>
    expect((await route.GET!(request, params)).status).toBe(401)
    expect(mocks.bySlug).not.toHaveBeenCalled()
  })
})
