import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Parity part C: "Post as" and "Show less like this" work for the member behind the bearer token with no website
 * cookie session. Here requireAwsUser, the cookie-bound feed reads and the website's server action all throw, as they
 * would for an app request (the #806 sign-out bug); the routes still answer for the bearer member.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    cookieGetPostById: noCookie(),
    cookieGetPostingOrganizations: noCookie(),
    cookieFeedbackAction: noCookie(),
    feedQueriesFor: vi.fn(),
    getPostById: vi.fn(),
    getPostingOrganizations: vi.fn(),
    recordFeedFeedback: vi.fn(async () => true),
    incrementRankingMetric: vi.fn(async () => undefined),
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
  getPostById: mocks.cookieGetPostById,
  getPostingOrganizations: mocks.cookieGetPostingOrganizations,
}))
vi.mock('@/features/signals/repository', () => ({
  signalsRepository: { recordFeedFeedback: mocks.recordFeedFeedback },
  incrementRankingMetric: mocks.incrementRankingMetric,
}))
vi.mock('@/features/signals/actions', () => ({ feedFeedbackAction: mocks.cookieFeedbackAction }))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const POST_ID = '33333333-3333-4333-8333-333333333333'
const ORGANIZATION = { id: '44444444-4444-4444-8444-444444444444', slug: 'placeholder-lines', name: 'Placeholder Lines', logoUrl: null }
const feedPost = { id: POST_ID, viewerOwns: false, viewerCanDelete: false }
type Route = (request: Request, params: unknown) => Promise<Response>

describe('production post extras (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.getPostById.mockResolvedValue(feedPost)
    mocks.getPostingOrganizations.mockResolvedValue([ORGANIZATION])
    mocks.feedQueriesFor.mockImplementation(() => ({ getPostById: mocks.getPostById, getPostingOrganizations: mocks.getPostingOrganizations }))
  })

  function expectNoCookieRead() {
    expect(mocks.cookieGetPostById).not.toHaveBeenCalled()
    expect(mocks.cookieGetPostingOrganizations).not.toHaveBeenCalled()
    expect(mocks.cookieFeedbackAction).not.toHaveBeenCalled()
  }

  it('GET /posts/publishers lists the bearer member’s organizations through the route', async () => {
    const { GET } = await import('@/app/api/mobile/v1/posts/publishers/route') as { GET: Route }
    const response = await GET(new Request('https://seanshore.example/api/mobile/v1/posts/publishers', { headers: { authorization: 'Bearer t' } }), undefined)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ organizations: [ORGANIZATION] })
    expect(mocks.feedQueriesFor).toHaveBeenCalledWith(USER)
    expectNoCookieRead()
  })

  it('POST /posts/:id/feedback records the feedback with the bearer member’s id through the route', async () => {
    const { POST } = await import('@/app/api/mobile/v1/posts/[id]/feedback/route') as { POST: Route }
    const response = await POST(new Request(`https://seanshore.example/api/mobile/v1/posts/${POST_ID}/feedback`, {
      method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'show_less' }),
    }), { params: Promise.resolve({ id: POST_ID }) })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ recorded: true })
    expect(mocks.feedQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.recordFeedFeedback).toHaveBeenCalledWith(USER.id, POST_ID, 'show_less')
    expect(mocks.incrementRankingMetric).toHaveBeenCalledWith('feed.show_less')
    expectNoCookieRead()
  })
})
