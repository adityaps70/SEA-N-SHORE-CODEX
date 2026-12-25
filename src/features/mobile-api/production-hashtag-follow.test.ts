import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * G2 (hashtag follow): the production wiring, through the real route, for a member signed in with a bearer token and
 * no website cookie session. The cookie-bound reads the website's own follow action uses (features/hashtags/actions.ts)
 * throw here, as they would for an app request.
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
      isFollowingHashtag: vi.fn(async () => true),
      followHashtag: vi.fn(async () => true),
      unfollowHashtag: vi.fn(async () => true),
      getHashtagSummary: vi.fn(async () => ({ tag: 'sire', postCount: 9, followerCount: 2 })),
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
vi.mock('@/features/hashtags/repository', () => ({ hashtagRepository: mocks.repository }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, context: unknown) => Promise<Response>
const params = { params: Promise.resolve({ tag: 'SIRE' }) }
const request = (init: RequestInit = {}) => new Request('https://seanshore.example/api/mobile/v1/hashtags/SIRE/follow', {
  ...init, headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
})

describe('production hashtag follow (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('GET reads the follow state and counts for the member behind the bearer token', async () => {
    const { GET } = await import('@/app/api/mobile/v1/hashtags/[tag]/follow/route') as unknown as { GET: Route }
    expect(await (await GET(request(), params)).json()).toEqual({ tag: 'sire', following: true, followers: 2, posts: 9 })
    expect(mocks.repository.isFollowingHashtag).toHaveBeenCalledWith(USER.id, 'sire')
    expect(mocks.repository.getHashtagSummary).toHaveBeenCalledWith('sire')
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST follows and unfollows as the member, after the website’s active-account check', async () => {
    const { POST } = await import('@/app/api/mobile/v1/hashtags/[tag]/follow/route') as unknown as { POST: Route }
    expect((await POST(request({ method: 'POST', body: JSON.stringify({ following: true }) }), params)).status).toBe(200)
    expect(mocks.getAccessContext).toHaveBeenCalledWith(USER.id)
    expect(mocks.repository.followHashtag).toHaveBeenCalledWith(USER.id, 'sire')
    expect((await POST(request({ method: 'POST', body: JSON.stringify({ following: false }) }), params)).status).toBe(200)
    expect(mocks.repository.unfollowHashtag).toHaveBeenCalledWith(USER.id, 'sire')
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
