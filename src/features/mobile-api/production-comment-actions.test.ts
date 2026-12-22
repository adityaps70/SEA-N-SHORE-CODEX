import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 1 (January): the app's comment like, edit and delete, through the production wiring, for a member signed in
 * with a bearer token and no website cookie session (the 22 Dec sign-out bug was a cookie-bound read in app code).
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  return {
    AwsAuthenticationRequiredError,
    requireAwsUser: vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') }),
    feedQueriesFor: vi.fn(),
    getAllPostComments: vi.fn(),
    getPostById: vi.fn(),
    getCommentForInteraction: vi.fn(),
    setCommentReaction: vi.fn(async () => true),
    updateComment: vi.fn(async () => ({})),
    deleteComment: vi.fn(async () => ({})),
    flag: vi.fn(async () => undefined),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.requireAwsUser,
  getAwsVerifiedUser: mocks.requireAwsUser,
}))
vi.mock('@/features/feed/queries', () => ({ feedQueriesFor: mocks.feedQueriesFor }))
vi.mock('@/features/feed/repository', () => ({ feedRepository: { getCommentForInteraction: mocks.getCommentForInteraction } }))
vi.mock('@/features/feed/service', () => ({
  addPostCommentWithAurora: vi.fn(),
  setPostReactionWithAurora: vi.fn(),
  setCommentReactionWithAurora: mocks.setCommentReaction,
  updateCommentWithAurora: mocks.updateComment,
  deleteCommentWithAurora: mocks.deleteComment,
}))
vi.mock('@/features/feed/automated-moderation-flag', () => ({ flagAutomatedModeration: mocks.flag }))
vi.mock('@/features/moderation/automated', () => ({
  assessPlatformText: () => ({ decision: 'allow', category: null, reason: null, ruleIds: [] }),
  moderationBlockMessage: () => 'blocked',
}))
vi.mock('@/lib/errors/user-messages', () => ({ messageForErrorCode: (code: string) => code }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const POST_ID = '22222222-2222-4222-8222-222222222222'
const COMMENT_ID = '33333333-3333-4333-8333-333333333333'
const author = { id: USER.id, slug: 'member', fullName: 'Member', avatarPath: null, avatarUrl: null, headline: null, rank: null, currentCompany: null }
const row = { id: COMMENT_ID, body: 'Hello', createdAt: '2026-12-10T08:00:00.000Z', updatedAt: '2026-12-10T08:00:00.000Z', author, viewerOwns: true, canEdit: true, reactionCount: 1, viewerReaction: 'like' }
const json = (payload: unknown) => new Request('https://seanshore.example/api/mobile/v1/comments', { method: 'POST', body: JSON.stringify(payload), headers: { 'content-type': 'application/json' } })

describe('production app comment actions (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.feedQueriesFor.mockImplementation(() => ({ getAllPostComments: mocks.getAllPostComments, getPostById: mocks.getPostById }))
    mocks.getAllPostComments.mockResolvedValue([row])
    mocks.getPostById.mockResolvedValue({ commentCount: 0 })
    mocks.getCommentForInteraction.mockResolvedValue({ postId: POST_ID })
  })

  it('likes a comment for the member behind the bearer token', async () => {
    const { mobilePostInteractions } = await import('./production-post-interactions')
    const response = await mobilePostInteractions.reactToComment(USER, COMMENT_ID, json({ reaction: 'like' }))
    expect(response.status).toBe(200)
    expect(mocks.getCommentForInteraction).toHaveBeenCalledWith(USER.id, COMMENT_ID)
    expect(mocks.setCommentReaction).toHaveBeenCalledWith(USER.id, COMMENT_ID, 'like')
    expect(mocks.feedQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('edits a comment for the member behind the bearer token', async () => {
    const { mobilePostInteractions } = await import('./production-post-interactions')
    const response = await mobilePostInteractions.comment(USER, json({ action: 'edit', commentId: COMMENT_ID, body: 'Hello again' }))
    expect(response.status).toBe(200)
    expect(mocks.updateComment).toHaveBeenCalledWith(USER.id, COMMENT_ID, 'Hello again', [], [])
    expect(mocks.flag).toHaveBeenCalledWith('comment', COMMENT_ID, expect.objectContaining({ decision: 'allow' }))
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('deletes a comment for the member behind the bearer token', async () => {
    const { mobilePostInteractions } = await import('./production-post-interactions')
    mocks.getAllPostComments.mockResolvedValue([])
    const response = await mobilePostInteractions.deleteComment(USER, COMMENT_ID)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ commentId: COMMENT_ID, comment: null, comments: 0 })
    expect(mocks.deleteComment).toHaveBeenCalledWith(USER.id, COMMENT_ID)
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })
})
