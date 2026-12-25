import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Parity part D: My Activities works for the member behind the bearer token with no website cookie session. Here
 * requireAwsUser and the website's cookie-bound reads (getMyActivityPosts and the rest, getAwsOwnProfile) throw, as
 * they would for an app request (the #806 sign-out bug); the route still answers for the bearer member.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    cookieReads: {
      getMyActivityPosts: noCookie(),
      getMyCommentActivity: noCookie(),
      getMyHiddenPosts: noCookie(),
      getMyRecentlyDeletedPosts: noCookie(),
      getAwsOwnProfile: noCookie(),
    },
    feedQueriesFor: vi.fn(),
    profileQueriesFor: vi.fn(),
    getAwsOwnProfile: vi.fn(async () => ({ id: 'own-profile' })),
    getMyActivityPosts: vi.fn(async () => ({ entries: [], nextCursor: null })),
    getMyCommentActivity: vi.fn(async () => ({ entries: [], nextCursor: null })),
    getMyHiddenPosts: vi.fn(async () => []),
    getMyRecentlyDeletedPosts: vi.fn(async () => [{ id: 'p', category: 'general', body: 'Gone', deletedAt: 'd', purgeAfter: 'u' }]),
    verifyMobileRequest: vi.fn(),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie(),
  getAwsVerifiedUser: mocks.noCookie(),
}))
vi.mock('@/features/feed/queries', () => ({
  feedQueriesFor: mocks.feedQueriesFor,
  getMyActivityPosts: mocks.cookieReads.getMyActivityPosts,
  getMyCommentActivity: mocks.cookieReads.getMyCommentActivity,
  getMyHiddenPosts: mocks.cookieReads.getMyHiddenPosts,
  getMyRecentlyDeletedPosts: mocks.cookieReads.getMyRecentlyDeletedPosts,
}))
vi.mock('@/features/profiles/aws-queries', () => ({
  profileQueriesFor: mocks.profileQueriesFor,
  getAwsOwnProfile: mocks.cookieReads.getAwsOwnProfile,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/video-urls', () => ({ mobileVideoUrls: { videoUrl: () => null, posterUrls: async () => new Map() } }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>

describe('production activities (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.feedQueriesFor.mockImplementation(() => ({
      getMyActivityPosts: mocks.getMyActivityPosts,
      getMyCommentActivity: mocks.getMyCommentActivity,
      getMyHiddenPosts: mocks.getMyHiddenPosts,
      getMyRecentlyDeletedPosts: mocks.getMyRecentlyDeletedPosts,
    }))
    mocks.profileQueriesFor.mockImplementation(() => ({ getAwsOwnProfile: mocks.getAwsOwnProfile }))
  })

  it('answers every tab for the bearer member through the route, reading no cookie', async () => {
    const { GET } = await import('@/app/api/mobile/v1/activities/route') as { GET: Route }
    for (const tab of ['posts', 'comments', 'hidden', 'deleted']) {
      const response = await GET(new Request(`https://seanshore.example/api/mobile/v1/activities?tab=${tab}`, { headers: { authorization: 'Bearer t' } }), undefined)
      expect(response.status, tab).toBe(200)
      expect((await response.json() as { tab: string }).tab).toBe(tab)
    }
    expect(mocks.feedQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.profileQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.getMyActivityPosts).toHaveBeenCalled()
    expect(mocks.getMyCommentActivity).toHaveBeenCalled()
    expect(mocks.getMyHiddenPosts).toHaveBeenCalled()
    expect(mocks.getMyRecentlyDeletedPosts).toHaveBeenCalled()
    for (const read of Object.values(mocks.cookieReads)) expect(read).not.toHaveBeenCalled()
  })
})
