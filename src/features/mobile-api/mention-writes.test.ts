import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { commentInputSchema, createPostInputSchema, updatePostInputSchema } from '@/features/feed/schemas'
import type { FeedComment, FeedPost } from '@/features/feed/types'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import { createMobileCreatePost } from './create-post'
import { mentionIssueMessage, mentionLimitMessage, mergedMentions, TOO_MANY_MEMBERS, TOO_MANY_ORGANIZATIONS } from './mention-ids'
import { createMobilePostInteractions } from './post-interactions'
import { createMobilePostMenu } from './post-menu'
import { createMobileShare } from './share'

/**
 * Batch 6: the "@" tags the app sends with a post, an edit, a repost and a comment go through the website's schemas
 * (at most 20 of each, ids only) to the website's services, which keep only members the writer may tag and notify them.
 */
const member: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'member@example.org' }
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ANNA = id(101)
const RAVI = id(102)
const HARBOUR = id(201)
const POST_ID = id(301)
const COMMENT_ID = id(401)
const allow: AutomatedModerationAssessment = { decision: 'allow', category: null, reason: null, ruleIds: [] }
const author = { id: member.id, slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, headline: null, rank: null, currentCompany: null }
const videos = { videoUrl: () => null, posterUrls: async () => new Map<string, string>() }
const json = (path: string, body: unknown) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const errorOf = async (response: Response) => (await response.json() as { error: { code: string; message: string } }).error
const many = (count: number, from: number) => Array.from({ length: count }, (_, n) => id(from + n))

function feedPost(overrides: Partial<FeedPost> = {}): FeedPost {
  return {
    id: POST_ID, category: 'general', body: 'Fair winds @Anna Rao @Harbour Co', postType: 'standard', createdAt: '2026-12-10T08:00:00.000Z',
    updatedAt: '2026-12-10T08:00:00.000Z', author, media: null, poll: null, reactionCount: 0, viewerReaction: null, likeCount: 0, viewerLiked: false,
    commentCount: 1, viewerSaved: false, viewerOwns: true, comments: [],
    mentions: [{ profileId: ANNA, slug: 'anna', fullName: 'Anna Rao' }],
    organizationMentions: [{ companyId: HARBOUR, slug: 'harbour', name: 'Harbour Co', logoUrl: null }],
    ...overrides,
  } as FeedPost
}

const shared = {
  assessText: vi.fn(() => allow),
  moderationBlockMessage: () => 'Website safety words.',
  flagForReview: vi.fn(async () => undefined),
  messageForErrorCode: (code: string) => `Website words for ${code}.`,
}

describe('mention ids: the website’s limits', () => {
  it('uses the website’s own words and limit', () => {
    const tooManyMembers = createPostInputSchema.safeParse({ mode: 'standard', category: 'technical_discussion', body: 'x', mentionProfileIds: many(21, 1000) })
    const tooManyOrganizations = updatePostInputSchema.safeParse({ postId: POST_ID, body: 'x', organizationMentionIds: many(21, 2000) })
    expect(tooManyMembers.success || mentionIssueMessage(tooManyMembers.error.issues)).toBe(TOO_MANY_MEMBERS)
    expect(tooManyOrganizations.success || mentionIssueMessage(tooManyOrganizations.error.issues)).toBe(TOO_MANY_ORGANIZATIONS)
    expect(mentionLimitMessage({ mentionProfileIds: many(20, 1000), organizationMentionIds: many(20, 2000) })).toBeNull()
    expect(mentionLimitMessage({ mentionProfileIds: many(21, 1000), organizationMentionIds: [] })).toBe(TOO_MANY_MEMBERS)
    expect(mentionLimitMessage({ mentionProfileIds: [], organizationMentionIds: many(21, 2000) })).toBe(TOO_MANY_ORGANIZATIONS)
    const notIds = commentInputSchema.safeParse({ postId: POST_ID, body: 'x', mentionProfileIds: ['someone'] })
    expect(notIds.success || mentionIssueMessage(notIds.error.issues)).toBe('Tag the people and organizations again.')
  })

  it('merges kept and added tags once each, kept first', () => {
    expect(mergedMentions({ mentionProfileIds: [ANNA], organizationMentionIds: [HARBOUR] }, { mentionProfileIds: [RAVI, ANNA], organizationMentionIds: [] })).toEqual({
      mentionProfileIds: [ANNA, RAVI], organizationMentionIds: [HARBOUR],
    })
  })
})

describe('POST /posts with tags', () => {
  function setup() {
    const deps = {
      ...shared,
      feedQueriesFor: vi.fn(() => ({ getPostById: vi.fn(async () => feedPost()) })),
      videos,
      createUpload: vi.fn(),
      verifyUpload: vi.fn(async () => undefined),
      createUploads: vi.fn(),
      createPosterUpload: vi.fn(),
      discardUpload: vi.fn(),
      createStandardPost: vi.fn(async () => POST_ID),
      createPollPost: vi.fn<(actorId: string, input: object) => Promise<string>>(async () => POST_ID),
      newId: () => POST_ID,
    }
    return { deps, api: createMobileCreatePost(deps) }
  }

  it('sends the tagged members and organizations to the website’s post service, deduplicated', async () => {
    const { api, deps } = setup()
    const body = { category: 'technical_discussion', body: 'Fair winds @Anna Rao @Harbour Co', mentionProfileIds: [ANNA, ANNA], organizationMentionIds: [HARBOUR] }
    expect((await api.createFromBody(member, body)).status).toBe(201)
    expect(deps.createStandardPost).toHaveBeenCalledWith(member.id, {
      category: 'technical_discussion', body: 'Fair winds @Anna Rao @Harbour Co', audience: 'members', mentionProfileIds: [ANNA], organizationMentionIds: [HARBOUR],
    })
    expect((await api.createFromBody(member, { category: 'technical_discussion', body: 'Which?', poll: { options: ['A', 'B'] }, mentionProfileIds: [RAVI] })).status).toBe(201)
    expect(deps.createPollPost).toHaveBeenCalledWith(member.id, expect.objectContaining({ mentionProfileIds: [RAVI] }))
    expect(deps.createPollPost.mock.calls[0]![1]).not.toHaveProperty('organizationMentionIds')
  })

  it('refuses too many tags or tags that are not ids, with the website’s words, and posts nothing', async () => {
    const { api, deps } = setup()
    expect(await errorOf(await api.createFromBody(member, { category: 'technical_discussion', body: 'x', mentionProfileIds: many(21, 1000) }))).toEqual({ code: 'invalid_request', message: TOO_MANY_MEMBERS })
    expect(await errorOf(await api.createFromBody(member, { category: 'technical_discussion', body: 'x', organizationMentionIds: ['harbour'] }))).toEqual({ code: 'invalid_request', message: 'Tag the people and organizations again.' })
    expect(deps.createStandardPost).not.toHaveBeenCalled()
  })
})

describe('POST /posts { action: "edit" } with tags', () => {
  function setup(post = feedPost()) {
    const service = {
      updatePost: vi.fn(async () => ({ id: POST_ID })), deletePost: vi.fn(), restoreDeletedPost: vi.fn(), setSaved: vi.fn(), setHidden: vi.fn(),
    }
    const deps = {
      ...shared,
      feedQueriesFor: vi.fn(() => ({ getPostById: vi.fn(async () => post), getSavedPosts: vi.fn(async () => []) })),
      videos,
      createPost: vi.fn(),
      service,
      mutes: { muteProfile: vi.fn(), muteOrganization: vi.fn(), unmuteTarget: vi.fn() },
    }
    return { service, menu: createMobilePostMenu(deps) }
  }

  it('keeps tags still named in the text and adds the ones the app tagged', async () => {
    const { menu, service } = setup()
    const response = await menu.posts(member, json('posts', { action: 'edit', postId: POST_ID, body: 'Fair winds @Anna Rao and @Ravi Kumar', mentionProfileIds: [RAVI] }))
    expect(response.status).toBe(200)
    expect(service.updatePost).toHaveBeenCalledWith(member.id, POST_ID, { body: 'Fair winds @Anna Rao and @Ravi Kumar', mentionProfileIds: [ANNA, RAVI], organizationMentionIds: [] })
  })

  it('refuses an edit that would tag more than the website allows', async () => {
    const { menu, service } = setup(feedPost({ body: '@Anna Rao', mentions: [{ profileId: ANNA, slug: 'anna', fullName: 'Anna Rao' }] }))
    const response = await menu.posts(member, json('posts', { action: 'edit', postId: POST_ID, body: '@Anna Rao', mentionProfileIds: many(20, 1000) }))
    expect(await errorOf(response)).toEqual({ code: 'invalid_request', message: TOO_MANY_MEMBERS })
    expect(service.updatePost).not.toHaveBeenCalled()
  })
})

describe('POST /posts { action: "repost" } with tags', () => {
  it('tags people in the thoughts, as the website does', async () => {
    const repostPost = vi.fn(async () => id(302))
    const api = createMobileShare({
      ...shared,
      feedQueriesFor: vi.fn(() => ({ getPostById: vi.fn(async (postId: string) => feedPost({ id: postId })) })),
      videos,
      repostPost,
      networkHubFor: vi.fn() as never,
      messaging: { startDirectConversation: vi.fn(), sendMessage: vi.fn() },
      postShareUrl: vi.fn(),
      newId: () => id(999),
    })
    const response = await api.repost(member, json('posts', { action: 'repost', postId: POST_ID, body: 'Well said @Anna Rao', mentionProfileIds: [ANNA], organizationMentionIds: [HARBOUR] }))
    expect(response.status).toBe(201)
    expect(repostPost).toHaveBeenCalledWith(member.id, POST_ID, { body: 'Well said @Anna Rao', mentionProfileIds: [ANNA], organizationMentionIds: [HARBOUR] })
    const refused = await api.repost(member, json('posts', { action: 'repost', postId: POST_ID, body: 'x', mentionProfileIds: many(21, 1000) }))
    expect(await errorOf(refused)).toEqual({ code: 'invalid_request', message: TOO_MANY_MEMBERS })
  })
})

describe('POST /comments with tags', () => {
  function comment(overrides: Partial<FeedComment> = {}): FeedComment {
    return {
      id: COMMENT_ID, body: 'Thanks @Anna Rao', createdAt: '2026-12-10T08:01:00.000Z', updatedAt: '2026-12-10T08:01:00.000Z', viewerOwns: true, canEdit: true,
      deleted: false, author, parentCommentId: null, mentions: [{ profileId: ANNA, slug: 'anna', fullName: 'Anna Rao' }], organizationMentions: [],
      ...overrides,
    } as FeedComment
  }

  function setup() {
    const queries = {
      getPostById: vi.fn(async () => feedPost({ comments: [comment()] })),
      getAllPostComments: vi.fn(async () => [comment()]),
    }
    const deps = {
      ...shared,
      feedQueriesFor: vi.fn(() => queries),
      setPostReaction: vi.fn(),
      addComment: vi.fn(async () => COMMENT_ID),
      commentForInteraction: vi.fn(async () => ({ postId: POST_ID })),
      setCommentReaction: vi.fn(),
      updateComment: vi.fn(async () => ({})),
      deleteComment: vi.fn(),
    }
    return { deps, interactions: createMobilePostInteractions(deps) }
  }

  it('sends the tags of a new comment to the website’s comment service', async () => {
    const { interactions, deps } = setup()
    const response = await interactions.comment(member, json('comments', { postId: POST_ID, body: 'Thanks @Anna Rao', mentionProfileIds: [ANNA], organizationMentionIds: [HARBOUR] }))
    expect(response.status).toBe(201)
    expect(deps.addComment).toHaveBeenCalledWith(member.id, POST_ID, 'Thanks @Anna Rao', null, [ANNA], [HARBOUR])
    const refused = await interactions.comment(member, json('comments', { postId: POST_ID, body: 'x', organizationMentionIds: many(21, 2000) }))
    expect(await errorOf(refused)).toEqual({ code: 'invalid_request', message: TOO_MANY_ORGANIZATIONS })
  })

  it('keeps the tags still named in an edited comment and adds the new ones', async () => {
    const { interactions, deps } = setup()
    const response = await interactions.comment(member, json('comments', { action: 'edit', commentId: COMMENT_ID, body: 'Thanks @Anna Rao and @Harbour Co', organizationMentionIds: [HARBOUR] }))
    expect(response.status).toBe(200)
    expect(deps.updateComment).toHaveBeenCalledWith(member.id, COMMENT_ID, 'Thanks @Anna Rao and @Harbour Co', [ANNA], [HARBOUR])
  })
})
