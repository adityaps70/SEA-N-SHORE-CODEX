import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 5 (organisation follow): the production wiring, through the real route, for a member signed in with a bearer
 * token and no website cookie session. The cookie-bound reads the website's own follow action uses
 * (features/organizations/follow-actions.ts) throw here, as they would for an app request.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => { throw new AwsAuthenticationRequiredError('no cookie session') }
  return {
    AwsAuthenticationRequiredError,
    noCookie: vi.fn(async () => noCookie()),
    verifyMobileRequest: vi.fn(),
    getAccessContext: vi.fn(async () => ({ accountActive: true })),
    repository: {
      getBySlug: vi.fn(async () => ({ id: '00000000-0000-4000-8000-0000000000c1', slug: 'placeholder-shipping', closure: null })),
      getFollowState: vi.fn(async () => ({ followerCount: 7, following: true })),
      followOrganization: vi.fn(async () => undefined),
      unfollowOrganization: vi.fn(async () => undefined),
    },
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/access/repository', () => ({ accessRepository: { getAccessContext: mocks.getAccessContext } }))
vi.mock('@/features/organizations/workspace-repository', () => ({ organizationWorkspaceRepository: mocks.repository }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const COMPANY_ID = '00000000-0000-4000-8000-0000000000c1'
type Route = (request: Request, context: unknown) => Promise<Response>
const params = { params: Promise.resolve({ slug: 'placeholder-shipping' }) }
const request = (init: RequestInit = {}) => new Request('https://seanshore.example/api/mobile/v1/organizations/placeholder-shipping/follow', {
  ...init, headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
})

describe('production organisation follow (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('GET reads the follow state for the member behind the bearer token', async () => {
    const { GET } = await import('@/app/api/mobile/v1/organizations/[slug]/follow/route') as unknown as { GET: Route }
    expect(await (await GET(request(), params)).json()).toEqual({ following: true, followers: 7 })
    expect(mocks.repository.getFollowState).toHaveBeenCalledWith(COMPANY_ID, USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST follows and unfollows as the member, after the website’s active-account check', async () => {
    const { POST } = await import('@/app/api/mobile/v1/organizations/[slug]/follow/route') as unknown as { POST: Route }
    expect((await POST(request({ method: 'POST', body: JSON.stringify({ following: true }) }), params)).status).toBe(200)
    expect(mocks.getAccessContext).toHaveBeenCalledWith(USER.id)
    expect(mocks.repository.followOrganization).toHaveBeenCalledWith(USER.id, COMPANY_ID)
    expect((await POST(request({ method: 'POST', body: JSON.stringify({ following: false }) }), params)).status).toBe(200)
    expect(mocks.repository.unfollowOrganization).toHaveBeenCalledWith(USER.id, COMPANY_ID)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
