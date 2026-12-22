import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 1 (post menu): every route works for the member behind the bearer token with no website cookie session. The
 * website's cookie-bound reads and server actions throw AwsAuthenticationRequiredError here (an app request has no
 * cookie), which withMobileAuth would answer as 401 and the app would sign out: the 22 Dec bug. The production wiring
 * must reach the feed through feedQueriesFor(user) and the services with the member's id.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    cookieGetPostById: noCookie(),
    cookieGetSavedPosts: noCookie(),
    feedQueriesFor: vi.fn(),
    getPostById: vi.fn(),
    getSavedPosts: vi.fn(),
    updatePost: vi.fn(async () => ({ id: 'p' })),
    deletePost: vi.fn(async () => true),
    restorePost: vi.fn(async () => true),
    setSaved: vi.fn(async () => true),
    setHidden: vi.fn(async () => true),
    muteProfile: vi.fn(async () => undefined),
    muteOrganization: vi.fn(async () => undefined),
    unmuteTarget: vi.fn(async () => true),
    createFromBody: vi.fn(async () => Response.json({ post: {} }, { status: 201 })),
    flag: vi.fn(async () => undefined),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie(),
}))
vi.mock('@/features/feed/queries', () => ({
  feedQueriesFor: mocks.feedQueriesFor,
  getPostById: mocks.cookieGetPostById,
  getSavedPosts: mocks.cookieGetSavedPosts,
}))
vi.mock('@/features/feed/service', () => ({
  updatePostWithAurora: mocks.updatePost,
  deletePostWithAurora: mocks.deletePost,
  restoreDeletedPostWithAurora: mocks.restorePost,
  setPostSavedWithAurora: mocks.setSaved,
  setPostHiddenWithAurora: mocks.setHidden,
}))
vi.mock('@/features/signals/repository', () => ({
  signalsRepository: { muteProfile: mocks.muteProfile, muteOrganization: mocks.muteOrganization, unmuteTarget: mocks.unmuteTarget },
}))
vi.mock('@/features/feed/automated-moderation-flag', () => ({ flagAutomatedModeration: mocks.flag }))
vi.mock('@/features/moderation/automated', () => ({
  assessPlatformText: vi.fn(() => ({ decision: 'allow', category: null, reason: null, ruleIds: [] })),
  moderationBlockMessage: vi.fn(() => 'blocked'),
}))
vi.mock('./production-create-post', () => ({ mobileCreatePost: { createFromBody: mocks.createFromBody } }))
vi.mock('./video-urls', () => ({ mobileVideoUrls: { videoUrl: () => null, posterUrls: async () => new Map() } }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const POST_ID = '33333333-3333-4333-8333-333333333333'
const AUTHOR = '22222222-2222-4222-8222-222222222222'
const feedPost = {
  id: POST_ID, category: 'general', body: 'Fair winds', postType: 'standard', createdAt: '2026-12-22T00:00:00.000Z', updatedAt: '2026-12-22T00:00:00.000Z',
  author: { id: AUTHOR, slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, headline: null, rank: null, currentCompany: null },
  media: null, poll: null, likeCount: 0, viewerLiked: false, commentCount: 0, viewerSaved: true, viewerOwns: false, viewerFollowsAuthor: true, comments: [],
}
const json = (path: string, body: unknown, method = 'POST') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method, headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, body: JSON.stringify(body),
})

describe('production post menu (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getPostById.mockResolvedValue(feedPost)
    mocks.getSavedPosts.mockResolvedValue([feedPost])
    mocks.feedQueriesFor.mockImplementation(() => ({ getPostById: mocks.getPostById, getSavedPosts: mocks.getSavedPosts }))
  })

  async function menu() {
    return (await import('./production-post-menu')).mobilePostMenu
  }

  function expectNoCookieRead() {
    expect(mocks.cookieGetPostById).not.toHaveBeenCalled()
    expect(mocks.cookieGetSavedPosts).not.toHaveBeenCalled()
  }

  it('edits a post for the bearer member (POST /posts { action: "edit" })', async () => {
    const response = await (await menu()).posts(USER, json('posts', { action: 'edit', postId: POST_ID, body: 'New text' }))
    expect(response.status).toBe(200)
    expect(mocks.feedQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.updatePost).toHaveBeenCalledWith(USER.id, POST_ID, { body: 'New text', mentionProfileIds: [], organizationMentionIds: [] })
    expect(((await response.json()) as { post: { viewer: unknown } }).post.viewer).toEqual({
      reaction: null, saved: true, owns: false, canEdit: false, canDelete: false, followsAuthor: true,
    })
    expectNoCookieRead()
  })

  it('still publishes a new post through the create code (POST /posts without action)', async () => {
    const body = { category: 'general', body: 'Hello' }
    expect((await (await menu()).posts(USER, json('posts', body))).status).toBe(201)
    expect(mocks.createFromBody).toHaveBeenCalledWith(USER, body)
  })

  it('deletes, restores, saves and hides with the member’s id', async () => {
    const m = await menu()
    expect((await m.remove(USER, POST_ID)).status).toBe(200)
    expect((await m.restore(USER, POST_ID)).status).toBe(200)
    expect((await m.save(USER, POST_ID, json(`posts/${POST_ID}/save`, { saved: true }))).status).toBe(200)
    expect((await m.hide(USER, POST_ID, json(`posts/${POST_ID}/hide`, { hidden: true }))).status).toBe(200)
    expect(mocks.deletePost).toHaveBeenCalledWith(USER.id, POST_ID)
    expect(mocks.restorePost).toHaveBeenCalledWith(USER.id, POST_ID)
    expect(mocks.setSaved).toHaveBeenCalledWith(USER.id, POST_ID, true)
    expect(mocks.setHidden).toHaveBeenCalledWith(USER.id, POST_ID, true)
  })

  it('mutes and unmutes with the website’s mute records for the member', async () => {
    const m = await menu()
    expect((await m.mute(USER, POST_ID, json(`posts/${POST_ID}/mute`, { muted: true }))).status).toBe(200)
    expect((await m.mute(USER, POST_ID, json(`posts/${POST_ID}/mute`, { muted: false }))).status).toBe(200)
    expect(mocks.muteProfile).toHaveBeenCalledWith(USER.id, AUTHOR)
    expect(mocks.unmuteTarget).toHaveBeenCalledWith(USER.id, { profileId: AUTHOR })
    expectNoCookieRead()
  })

  it('lists saved posts for the bearer member (GET /posts/saved)', async () => {
    const response = await (await menu()).saved(USER)
    expect(response.status).toBe(200)
    expect(((await response.json()) as { posts: unknown[] }).posts).toHaveLength(1)
    expect(mocks.feedQueriesFor).toHaveBeenCalledWith(USER)
    expectNoCookieRead()
  })
})
