import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { FeedComment, FeedPost, PostReactionType } from '@/features/feed/types'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import {
  createMobilePostInteractions,
  decodeCommentsCursor,
  encodeCommentsCursor,
  MOBILE_COMMENTS_PAGE_SIZE,
  type MobileComment,
} from './post-interactions'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const author = { id: '00000000-0000-4000-8000-000000000002', slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: 'avatars/a.webp', avatarUrl: 'https://cdn.example/a.webp', headline: 'Second Officer', rank: 'second_officer', currentCompany: null }
const POST_ID = '00000000-0000-4000-8000-0000000000a1'
const NEW_COMMENT = '00000000-0000-4000-8000-0000000000f9'

const commentId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
function comment(n: number, overrides: Partial<FeedComment> = {}): FeedComment {
  return {
    id: commentId(n),
    body: `Comment ${n}`,
    createdAt: new Date(Date.UTC(2026, 11, 10, 8, n)).toISOString(),
    updatedAt: new Date(Date.UTC(2026, 11, 10, 8, n)).toISOString(),
    viewerOwns: false,
    deleted: false,
    author,
    parentCommentId: null,
    ...overrides,
  }
}

function post(overrides: Partial<FeedPost> = {}): FeedPost {
  return {
    id: POST_ID,
    category: 'general' as FeedPost['category'],
    body: 'Fair winds',
    postType: 'standard',
    createdAt: '2026-12-10T08:00:00.000Z',
    updatedAt: '2026-12-10T08:00:00.000Z',
    author,
    media: null,
    poll: null,
    reactionCount: 4,
    viewerReaction: null,
    likeCount: 1,
    viewerLiked: false,
    commentCount: 2,
    viewerSaved: false,
    comments: [],
    ...overrides,
  }
}

const allow: AutomatedModerationAssessment = { decision: 'allow', category: null, reason: null, ruleIds: [] }

function setup(options: { post?: FeedPost | null; after?: FeedPost | null; comments?: FeedComment[] | null; assessment?: AutomatedModerationAssessment } = {}) {
  const visible = options.post === undefined ? post() : options.post
  const queries = {
    getPostById: vi.fn(async () => visible),
    getAllPostComments: vi.fn(async () => options.comments === undefined ? [comment(1)] : options.comments),
  }
  if (options.after !== undefined) queries.getPostById.mockResolvedValueOnce(visible).mockResolvedValueOnce(options.after)
  const deps = {
    feedQueriesFor: vi.fn(() => queries),
    setPostReaction: vi.fn<(actorId: string, postId: string, reaction: PostReactionType | null) => Promise<boolean>>(async () => true),
    addComment: vi.fn(async () => NEW_COMMENT),
    assessText: vi.fn(() => options.assessment ?? allow),
    moderationBlockMessage: () => 'Website safety words.',
    flagForReview: vi.fn(async () => undefined),
    messageForErrorCode: vi.fn((code: string) => `Website words for ${code}.`),
  }
  return { interactions: createMobilePostInteractions(deps), deps, queries }
}

const json = (path: string, payload: unknown) => new Request(`https://seanshore.net/api/mobile/v1${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
})
const get = (query = '') => new Request(`https://seanshore.net/api/mobile/v1/posts/${POST_ID}/comments${query}`)
async function body<T>(response: Response) { return response.json() as Promise<T> }

describe('POST /api/mobile/v1/posts/:id/reaction', () => {
  it('likes with the website’s reaction service as the bearer member, and answers the new state', async () => {
    const { interactions, deps, queries } = setup()
    const response = await interactions.react(viewer, POST_ID, json(`/posts/${POST_ID}/reaction`, { reaction: 'like' }))
    expect(response.status).toBe(200)
    expect(await body(response)).toEqual({ reaction: 'like', reactions: 5 })
    expect(deps.feedQueriesFor).toHaveBeenCalledWith(viewer)
    expect(queries.getPostById).toHaveBeenCalledWith(POST_ID)
    expect(deps.setPostReaction).toHaveBeenCalledWith(viewer.id, POST_ID, 'like')
  })

  it('changes and removes a reaction without counting the viewer twice', async () => {
    const reacted = post({ viewerReaction: 'support', reactionCount: 4 })
    const change = setup({ post: reacted })
    expect(await body(await change.interactions.react(viewer, POST_ID, json('/r', { reaction: 'respect' })))).toEqual({ reaction: 'respect', reactions: 4 })
    const remove = setup({ post: reacted })
    expect(await body(await remove.interactions.react(viewer, POST_ID, json('/r', { reaction: null })))).toEqual({ reaction: null, reactions: 3 })
    expect(remove.deps.setPostReaction).toHaveBeenCalledWith(viewer.id, POST_ID, null)
  })

  it('accepts the website’s reaction types only', async () => {
    const { interactions, deps } = setup()
    for (const reaction of ['support', 'respect', 'on_point']) {
      expect((await interactions.react(viewer, POST_ID, json('/r', { reaction }))).status).toBe(200)
    }
    expect((await interactions.react(viewer, POST_ID, json('/r', { reaction: 'love' }))).status).toBe(400)
    expect((await interactions.react(viewer, POST_ID, json('/r', {}))).status).toBe(400)
    expect(deps.setPostReaction).toHaveBeenCalledTimes(3)
  })

  it('is 404 for a post the viewer can’t see (or a bad id), changing nothing', async () => {
    const { interactions, deps } = setup({ post: null })
    const response = await interactions.react(viewer, POST_ID, json('/r', { reaction: 'like' }))
    expect(response.status).toBe(404)
    expect((await body<{ error: { code: string } }>(response)).error.code).toBe('not_found')
    expect((await interactions.react(viewer, 'nope', json('/r', { reaction: 'like' }))).status).toBe(404)
    expect(deps.setPostReaction).not.toHaveBeenCalled()
  })

  it('answers the website’s quota as 429 rate_limited, and an unavailable post as 404 (never 401)', async () => {
    const { interactions, deps } = setup()
    deps.setPostReaction.mockRejectedValueOnce(new Error('feed_reaction_rate_limited'))
    const limited = await interactions.react(viewer, POST_ID, json('/r', { reaction: 'like' }))
    expect(limited.status).toBe(429)
    expect(await body(limited)).toEqual({ error: { code: 'rate_limited', message: 'Website words for feed_reaction_rate_limited.' } })
    deps.setPostReaction.mockRejectedValueOnce(new Error('feed_interaction_unavailable'))
    expect((await interactions.react(viewer, POST_ID, json('/r', { reaction: 'like' }))).status).toBe(404)
    deps.setPostReaction.mockRejectedValueOnce(new Error('boom'))
    await expect(interactions.react(viewer, POST_ID, json('/r', { reaction: 'like' }))).rejects.toThrow('boom')
  })
})

describe('GET /api/mobile/v1/posts/:id/comments', () => {
  it('nests replies under their top-level comment, oldest first, as the website’s thread shows them', async () => {
    const { interactions, queries } = setup({
      comments: [
        comment(3, { parentCommentId: commentId(1) }),
        comment(1, { viewerOwns: true }),
        comment(2),
        comment(4, { parentCommentId: commentId(1), deleted: true, body: '' }),
        comment(5, { parentCommentId: commentId(2) }),
      ],
    })
    const result = await body<{ comments: MobileComment[]; nextCursor: string | null }>(await interactions.comments(viewer, POST_ID, get()))
    expect(queries.getAllPostComments).toHaveBeenCalledWith(POST_ID)
    expect(result.nextCursor).toBeNull()
    expect(result.comments.map((item) => [item.id, item.replies.map((reply) => reply.id)])).toEqual([
      [commentId(1), [commentId(3)]],
      [commentId(2), [commentId(5)]],
    ])
    expect(result.comments[0]).toEqual({
      id: commentId(1),
      createdAt: '2026-12-10T08:01:00.000Z',
      body: 'Comment 1',
      author: { id: author.id, slug: author.slug, fullName: author.fullName, avatarUrl: author.avatarUrl, headline: author.headline, rank: author.rank, currentOrganization: null },
      organization: null,
      parentId: null,
      replies: [expect.objectContaining({ id: commentId(3), parentId: commentId(1), replies: [], viewer: { owns: false } })],
      viewer: { owns: true },
      mentions: [],
      organizationMentions: [],
    })
    expect(JSON.stringify(result)).not.toContain('avatars/a.webp')
  })

  it('keeps a deleted top-level comment with live replies as a placeholder, without its author', async () => {
    const { interactions } = setup({ comments: [comment(1, { deleted: true, body: '', viewerOwns: false, mentions: [{ profileId: 'p9', slug: 'gone', fullName: 'Gone Member' }] }), comment(2, { parentCommentId: commentId(1), body: 'Thanks @Anna Rao', mentions: [{ profileId: 'p8', slug: 'anna', fullName: 'Anna Rao' }] })] })
    const [root] = (await body<{ comments: MobileComment[] }>(await interactions.comments(viewer, POST_ID, get()))).comments
    expect(root).toMatchObject({ id: commentId(1), body: '', author: { id: '', slug: '', fullName: 'Comment deleted', avatarUrl: null }, viewer: { owns: false } })
    expect(root!.replies.map((reply) => reply.id)).toEqual([commentId(2)])
    // A deleted comment shows no one's name; a live reply lists its mentions.
    expect(root!.mentions).toEqual([])
    expect(root!.replies[0]!.mentions).toEqual([{ slug: 'anna', fullName: 'Anna Rao' }])
  })

  it('pages top-level comments 10 at a time with an opaque cursor', async () => {
    const all = Array.from({ length: 23 }, (_, index) => comment(index + 1))
    const { interactions } = setup({ comments: all })
    const first = await body<{ comments: MobileComment[]; nextCursor: string }>(await interactions.comments(viewer, POST_ID, get()))
    expect(first.comments).toHaveLength(MOBILE_COMMENTS_PAGE_SIZE)
    expect(decodeCommentsCursor(first.nextCursor)).toEqual({ createdAt: first.comments[9]!.createdAt, id: commentId(10) })
    const second = await body<{ comments: MobileComment[]; nextCursor: string }>(await interactions.comments(viewer, POST_ID, get(`?cursor=${first.nextCursor}`)))
    expect(second.comments[0]!.id).toBe(commentId(11))
    const third = await body<{ comments: MobileComment[]; nextCursor: string | null }>(await interactions.comments(viewer, POST_ID, get(`?cursor=${second.nextCursor}`)))
    expect(third.comments.map((item) => item.id)).toEqual([commentId(21), commentId(22), commentId(23)])
    expect(third.nextCursor).toBeNull()
  })

  it('refuses a bad cursor, and is 404 for a post the viewer can’t see', async () => {
    const { interactions } = setup({ comments: null })
    expect((await interactions.comments(viewer, POST_ID, get('?cursor=junk'))).status).toBe(400)
    expect(decodeCommentsCursor(encodeCommentsCursor({ createdAt: '2026-12-10T08:00:00.000Z', id: POST_ID }))).not.toBeNull()
    expect((await interactions.comments(viewer, POST_ID, get())).status).toBe(404)
    expect((await interactions.comments(viewer, 'nope', get())).status).toBe(404)
  })
})

describe('POST comments', () => {
  const created = post({ commentCount: 3, comments: [comment(1), comment(249, { id: NEW_COMMENT, body: 'Well said', viewerOwns: true, parentCommentId: commentId(1) })] })

  it('comments through the website’s service, flags for review, and answers 201 with the comment and new total', async () => {
    const review: AutomatedModerationAssessment = { decision: 'review', category: 'spam_scams', reason: 'spam', ruleIds: ['r'] }
    const { interactions, deps } = setup({ after: created, assessment: review })
    const response = await interactions.comment(viewer, json('/comments', { postId: POST_ID, body: '  Well said  ', parentId: commentId(1) }))
    expect(response.status).toBe(201)
    const result = await body<{ comment: MobileComment; comments: number }>(response)
    expect(result.comments).toBe(3)
    expect(result.comment).toMatchObject({ id: NEW_COMMENT, body: 'Well said', parentId: commentId(1), replies: [], viewer: { owns: true }, organization: null })
    expect(deps.assessText).toHaveBeenCalledWith(['Well said'])
    expect(deps.addComment).toHaveBeenCalledWith(viewer.id, POST_ID, 'Well said', commentId(1), [], [])
    expect(deps.flagForReview).toHaveBeenCalledWith('comment', NEW_COMMENT, review)
  })

  it('takes the post id from the path on POST /posts/:id/comments', async () => {
    const { interactions, deps } = setup({ after: created })
    const response = await interactions.commentOnPost(viewer, POST_ID, json(`/posts/${POST_ID}/comments`, { body: 'Well said' }))
    expect(response.status).toBe(201)
    expect(deps.addComment).toHaveBeenCalledWith(viewer.id, POST_ID, 'Well said', null, [], [])
  })

  it('refuses empty and over-long text with the website’s words', async () => {
    const { interactions, deps } = setup()
    const empty = await interactions.commentOnPost(viewer, POST_ID, json('/c', { body: '   ' }))
    expect(empty.status).toBe(400)
    expect(await body(empty)).toEqual({ error: { code: 'invalid_request', message: 'Write a comment first.' } })
    const long = await interactions.commentOnPost(viewer, POST_ID, json('/c', { body: 'x'.repeat(2001) }))
    expect((await body<{ error: { message: string } }>(long)).error.message).toBe('Keep comments to 2,000 characters or fewer.')
    expect((await interactions.commentOnPost(viewer, POST_ID, json('/c', { body: 7 }))).status).toBe(400)
    expect((await interactions.commentOnPost(viewer, POST_ID, json('/c', ['x']))).status).toBe(400)
    expect(deps.addComment).not.toHaveBeenCalled()
  })

  it('stores nothing the safety filter refuses: 403 content_blocked with the website’s message', async () => {
    const { interactions, deps } = setup({ assessment: { decision: 'block', category: 'abusive_content', reason: 'harassment', ruleIds: ['r'] } })
    const response = await interactions.commentOnPost(viewer, POST_ID, json('/c', { body: 'nasty' }))
    expect(response.status).toBe(403)
    expect(await body(response)).toEqual({ error: { code: 'content_blocked', message: 'Website safety words.' } })
    expect(deps.addComment).not.toHaveBeenCalled()
  })

  it('is 404 for a post the viewer can’t see, a bad post id, or a reply to a missing comment', async () => {
    const hidden = setup({ post: null })
    expect((await hidden.interactions.commentOnPost(viewer, POST_ID, json('/c', { body: 'Hi' }))).status).toBe(404)
    expect((await hidden.interactions.comment(viewer, json('/comments', { postId: 'nope', body: 'Hi' }))).status).toBe(404)
    expect((await hidden.interactions.comment(viewer, json('/comments', { postId: POST_ID, body: 'Hi', parentId: 'nope' }))).status).toBe(404)
    expect(hidden.deps.addComment).not.toHaveBeenCalled()

    const { interactions, deps } = setup()
    deps.addComment.mockRejectedValueOnce(new Error('feed_comment_parent_unavailable'))
    const parent = await interactions.comment(viewer, json('/comments', { postId: POST_ID, body: 'Hi', parentId: commentId(9) }))
    expect(parent.status).toBe(404)
    expect((await body<{ error: { message: string } }>(parent)).error.message).toMatch(/replying to/)
    deps.addComment.mockRejectedValueOnce(new Error('feed_interaction_unavailable'))
    expect((await interactions.comment(viewer, json('/comments', { postId: POST_ID, body: 'Hi' }))).status).toBe(404)
  })

  it('answers the website’s comment quota as 429 rate_limited', async () => {
    const { interactions, deps } = setup()
    deps.addComment.mockRejectedValueOnce(new Error('feed_comment_rate_limited'))
    const response = await interactions.comment(viewer, json('/comments', { postId: POST_ID, body: 'Hi' }))
    expect(response.status).toBe(429)
    expect(await body(response)).toEqual({ error: { code: 'rate_limited', message: 'Website words for feed_comment_rate_limited.' } })
    expect(deps.flagForReview).not.toHaveBeenCalled()
  })
})
