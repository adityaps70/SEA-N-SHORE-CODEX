import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 1: poll voting and the "N new posts" count must work for the member behind the bearer token alone. An app
 * request has no website cookie session: here every cookie-bound read throws, as it would in production, and the
 * routes still answer for the bearer member.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    verifyMobileRequest: vi.fn(),
    getPostById: vi.fn(),
    feedQueriesFor: vi.fn(),
    setPollVoteWithAurora: vi.fn(async () => true),
    countNewPosts: vi.fn(async () => 4),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
// The website's cookie-bound post read throws; only the bearer-bound feedQueriesFor(user) works.
vi.mock('@/features/feed/queries', () => ({ feedQueriesFor: mocks.feedQueriesFor, getPostById: mocks.noCookie }))
vi.mock('@/features/feed/service', () => ({ setPollVoteWithAurora: mocks.setPollVoteWithAurora }))
vi.mock('@/features/ranking/feed-candidates', () => ({ feedCandidateRepository: { countNewPosts: mocks.countNewPosts } }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const POST_ID = '22222222-2222-4222-8222-222222222222'
const OPTION = '33333333-3333-4333-8333-333333333333'
type Route = (request: Request, params: unknown) => Promise<Response>
const ROUTES = { vote: '@/app/api/mobile/v1/posts/[id]/vote/route', newCount: '@/app/api/mobile/v1/feed/new-count/route' }

const pollPost = (votes: number, viewerOptionId: string | null) => ({
  id: POST_ID, category: 'general', body: 'Which side?', postType: 'poll', createdAt: '2026-12-10T08:00:00.000Z', updatedAt: '2026-12-10T08:00:00.000Z',
  author: { id: USER.id, slug: 'placeholder', fullName: 'Placeholder', avatarPath: null, headline: null, rank: null, currentCompany: null },
  media: null, poll: { options: [{ id: OPTION, label: 'Port', position: 0, voteCount: votes }], totalVotes: votes, viewerOptionId },
  likeCount: 0, viewerLiked: false, commentCount: 0, viewerSaved: false, comments: [],
})

describe('production poll voting and new posts count (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.getPostById.mockResolvedValueOnce(pollPost(0, null)).mockResolvedValueOnce(pollPost(1, OPTION))
    mocks.feedQueriesFor.mockImplementation(() => ({ getPostById: mocks.getPostById }))
  })

  it('POST /posts/:id/vote votes for the member behind the bearer token', async () => {
    const route = await import(ROUTES.vote) as Record<string, Route>
    const response = await route.POST!(new Request(`https://seanshore.example/api/mobile/v1/posts/${POST_ID}/vote`, {
      method: 'POST',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: JSON.stringify({ optionId: OPTION }),
    }), { params: Promise.resolve({ id: POST_ID }) })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ poll: { options: [{ id: OPTION, label: 'Port', votes: 1 }], totalVotes: 1, viewerOptionId: OPTION } })
    expect(mocks.feedQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.setPollVoteWithAurora).toHaveBeenCalledWith(USER.id, POST_ID, OPTION)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /feed/new-count counts for the member behind the bearer token', async () => {
    const route = await import(ROUTES.newCount) as Record<string, Route>
    const response = await route.GET!(new Request('https://seanshore.example/api/mobile/v1/feed/new-count?since=2026-12-22T08:00:00.000Z', {
      headers: { authorization: 'Bearer t' },
    }), undefined)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ count: 4 })
    expect(mocks.countNewPosts).toHaveBeenCalledWith(USER.id, new Date('2026-12-22T08:00:00.000Z'))
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
