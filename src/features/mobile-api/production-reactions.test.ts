import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Who reacted (batch 1): the production wiring must read the list for the member behind the bearer token. App requests
 * have no website cookie session, so anything that looks for one (requireAwsUser, the website's loadReactionDetails
 * action, the access context) throws here, as it would in production; the real feed service runs against a fake
 * repository.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => { throw new AwsAuthenticationRequiredError('no cookie session') }
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    repository: {
      isMemberReady: vi.fn(async () => true),
      getInteractablePost: vi.fn(async () => ({ id: 'post' })),
      getCommentForInteraction: vi.fn(async () => ({ id: 'comment' })),
      listReactionDetails: vi.fn(),
    },
    resolveFeedMediaUrls: vi.fn(async (paths: string[]) => new Map(paths.map((path) => [path, `https://cdn.example/${path}`]))),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: vi.fn(async () => mocks.noCookie()),
  getAwsVerifiedUser: vi.fn(async () => mocks.noCookie()),
}))
vi.mock('@/features/access/server', () => ({ getAccessContext: vi.fn(async () => mocks.noCookie()) }))
vi.mock('@/lib/db/client', () => ({
  withTransaction: vi.fn(async (fn: (client: unknown) => unknown) => fn({})),
  query: vi.fn(async () => { throw new Error('unexpected query') }),
}))
vi.mock('@/features/feed/repository', async (importOriginal) => ({
  ...await importOriginal<object>(),
  createFeedRepositoryForClient: () => mocks.repository,
}))
vi.mock('@/features/feed/social-writer', () => ({ createFeedSocialWriterForClient: () => ({}) }))
vi.mock('@/features/social/quotas', () => ({ createSocialActionQuotasForClient: () => ({ consume: vi.fn() }) }))
vi.mock('@/features/feed/media', async (importOriginal) => ({
  ...await importOriginal<object>(),
  resolveFeedMediaUrls: mocks.resolveFeedMediaUrls,
}))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const POST_ID = '22222222-2222-4222-8222-222222222222'
const COMMENT_ID = '33333333-3333-4333-8333-333333333333'
const row = {
  profile_id: '44444444-4444-4444-8444-444444444444',
  slug: 'placeholder.member',
  full_name: 'Placeholder Member',
  avatar_path: 'avatars/a.webp',
  headline: 'Second Officer',
  role_key: null,
  role_other_text: null,
  rank: 'Second Officer',
  current_company: 'Placeholder Shipping',
  reaction_type: 'like',
  reacted_at: '2026-12-20T10:00:00.000Z',
}

const get = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })

describe('production who-reacted (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.repository.listReactionDetails.mockResolvedValue({ rows: [row], nextCursor: null })
  })

  it('lists a post’s reactors for the member behind the bearer token', async () => {
    const { mobileReactions } = await import('./production-reactions')
    const response = await mobileReactions.post(USER, POST_ID, get(`posts/${POST_ID}/reactions`))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      reactors: [{
        id: row.profile_id, slug: row.slug, fullName: row.full_name, avatarUrl: 'https://cdn.example/avatars/a.webp',
        headline: row.headline, rank: expect.any(String), currentOrganization: 'Placeholder Shipping',
        reaction: 'like', reactedAt: '2026-12-20T10:00:00.000Z',
      }],
      nextCursor: null,
    })
    expect(mocks.repository.isMemberReady).toHaveBeenCalledWith(USER.id)
    expect(mocks.repository.getInteractablePost).toHaveBeenCalledWith({ viewerProfileId: USER.id, postId: POST_ID })
    expect(mocks.repository.listReactionDetails).toHaveBeenCalledWith(expect.objectContaining({ viewerProfileId: USER.id, targetType: 'post', targetId: POST_ID, limit: 30 }))
  })

  it('lists a comment’s reactors the same way', async () => {
    const { mobileReactions } = await import('./production-reactions')
    const response = await mobileReactions.comment(USER, COMMENT_ID, get(`comments/${COMMENT_ID}/reactions?reaction=like`))
    expect(response.status).toBe(200)
    expect(mocks.repository.getCommentForInteraction).toHaveBeenCalledWith(USER.id, COMMENT_ID)
    expect(mocks.repository.listReactionDetails).toHaveBeenCalledWith(expect.objectContaining({ viewerProfileId: USER.id, targetType: 'comment', reaction: 'like' }))
  })

  it('answers 404, not 401, for a post the member can’t see', async () => {
    mocks.repository.getInteractablePost.mockResolvedValueOnce(null as never)
    const { mobileReactions } = await import('./production-reactions')
    const response = await mobileReactions.post(USER, POST_ID, get(`posts/${POST_ID}/reactions`))
    expect(response.status).toBe(404)
    expect(mocks.repository.listReactionDetails).not.toHaveBeenCalled()
  })
})
