import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { FeedPost } from '@/features/feed/types'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import { createMobilePostMenu, keptMentions, type MobilePostMenuDependencies } from './post-menu'

const USER: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const POST_ID = '00000000-0000-4000-8000-0000000000a1'
const AUTHOR = '00000000-0000-4000-8000-000000000002'
const COMPANY = '00000000-0000-4000-8000-0000000000c1'
const MENTIONED = '00000000-0000-4000-8000-0000000000d1'
const allow: AutomatedModerationAssessment = { decision: 'allow', category: null, reason: null, ruleIds: [] } as unknown as AutomatedModerationAssessment
const block = { decision: 'block', category: 'abuse', reason: 'r', ruleIds: ['x'] } as unknown as AutomatedModerationAssessment

function post(overrides: Partial<FeedPost> = {}): FeedPost {
  return {
    id: POST_ID,
    category: 'general' as FeedPost['category'],
    body: 'Fair winds @Placeholder Mate',
    postType: 'standard',
    createdAt: '2026-12-10T08:00:00.000Z',
    updatedAt: '2026-12-10T08:00:00.000Z',
    author: { id: AUTHOR, slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, headline: null, rank: null, currentCompany: null },
    media: null,
    poll: null,
    likeCount: 0,
    viewerLiked: false,
    commentCount: 0,
    viewerSaved: false,
    viewerOwns: false,
    comments: [],
    mentions: [{ profileId: MENTIONED, slug: 'placeholder.mate', fullName: 'Placeholder Mate' }],
    organizationMentions: [{ companyId: COMPANY, slug: 'placeholder-lines', name: 'Placeholder Lines', logoUrl: null }],
    ...overrides,
  }
}

function setup(options: { post?: FeedPost | null; assessment?: AutomatedModerationAssessment } = {}) {
  const current = options.post === undefined ? post() : options.post
  const queries = {
    getPostById: vi.fn(async (id: string) => id === POST_ID ? current : null),
    getSavedPosts: vi.fn(async () => [post({ viewerSaved: true })]),
  }
  const deps = {
    feedQueriesFor: vi.fn(() => queries),
    videos: { videoUrl: vi.fn(() => null), posterUrls: vi.fn(async () => new Map<string, string>()) },
    createPost: vi.fn(async () => Response.json({ created: true }, { status: 201 })),
    service: {
      updatePost: vi.fn(async () => ({ id: POST_ID })),
      deletePost: vi.fn(async () => true),
      restoreDeletedPost: vi.fn(async () => true),
      setSaved: vi.fn(async () => true),
      setHidden: vi.fn(async () => true),
    },
    mutes: {
      muteProfile: vi.fn(async () => undefined),
      muteOrganization: vi.fn(async () => undefined),
      unmuteTarget: vi.fn(async () => true),
    },
    assessText: vi.fn(() => options.assessment ?? allow),
    moderationBlockMessage: vi.fn(() => 'This text can’t be posted.'),
    flagForReview: vi.fn(async () => undefined),
  } satisfies MobilePostMenuDependencies
  return { deps, queries, menu: createMobilePostMenu(deps) }
}

const json = (path: string, body: unknown, method = 'POST') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method,
  headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
  body: JSON.stringify(body),
})
const failing = (code: string) => vi.fn(async () => { throw new Error(code) })
const errorOf = async (response: Response) => (await response.json() as { error: { code: string; message: string } }).error

describe('POST /posts', () => {
  it('publishes a new post when the body has no action (the create code, unchanged)', async () => {
    const { deps, menu } = setup()
    const body = { category: 'general', body: 'Hello' }
    const response = await menu.posts(USER, json('posts', body))
    expect(response.status).toBe(201)
    expect(deps.createPost).toHaveBeenCalledWith(USER, body)
    expect(deps.service.updatePost).not.toHaveBeenCalled()
  })

  it('refuses an unknown action', async () => {
    const { deps, menu } = setup()
    const response = await menu.posts(USER, json('posts', { action: 'publish', body: 'x' }))
    expect(response.status).toBe(400)
    expect(deps.createPost).not.toHaveBeenCalled()
  })
})

describe('POST /posts { action: "edit" }', () => {
  it('edits the text with the website service, keeps tags still in the text, flags it for review and returns the post', async () => {
    const { deps, menu } = setup()
    const response = await menu.posts(USER, json('posts', { action: 'edit', postId: POST_ID, body: '  New text @Placeholder Mate  ' }))
    expect(response.status).toBe(200)
    expect(deps.service.updatePost).toHaveBeenCalledWith(USER.id, POST_ID, { body: 'New text @Placeholder Mate', mentionProfileIds: [MENTIONED], organizationMentionIds: [] })
    expect(deps.flagForReview).toHaveBeenCalledWith('post', POST_ID, allow)
    expect(deps.feedQueriesFor).toHaveBeenCalledWith(USER)
    const body = await response.json() as { post: { id: string; viewer: Record<string, unknown> } }
    expect(body.post.id).toBe(POST_ID)
    expect(body.post.viewer).toMatchObject({ canEdit: false, canDelete: false, followsAuthor: null })
  })

  it('passes a new audience through', async () => {
    const { deps, menu } = setup()
    await menu.posts(USER, json('posts', { action: 'edit', postId: POST_ID, body: 'Text', audience: 'anyone' }))
    expect(deps.service.updatePost).toHaveBeenCalledWith(USER.id, POST_ID, expect.objectContaining({ audience: 'anyone' }))
  })

  it('stores nothing the safety filter refuses', async () => {
    const { deps, menu } = setup({ assessment: block })
    const response = await menu.posts(USER, json('posts', { action: 'edit', postId: POST_ID, body: 'Bad' }))
    expect(response.status).toBe(403)
    expect((await errorOf(response)).code).toBe('content_blocked')
    expect(deps.service.updatePost).not.toHaveBeenCalled()
  })

  it('answers 404 for a post the member cannot see, and 400 for text over the limit', async () => {
    const { deps, menu } = setup({ post: null })
    expect((await menu.posts(USER, json('posts', { action: 'edit', postId: POST_ID, body: 'Text' }))).status).toBe(404)
    expect((await menu.posts(USER, json('posts', { action: 'edit', postId: 'nope', body: 'Text' }))).status).toBe(404)
    const long = await menu.posts(USER, json('posts', { action: 'edit', postId: POST_ID, body: 'x'.repeat(5001) }))
    expect(long.status).toBe(400)
    expect((await errorOf(long)).message).toBe('Keep posts to 5,000 characters or fewer.')
    expect(deps.service.updatePost).not.toHaveBeenCalled()
  })

  it('uses the website words for the service refusals', async () => {
    for (const [code, status, message] of [
      ['feed_post_edit_forbidden', 403, 'You can no longer edit this post. Only its author and the organization admins can change it.'],
      ['feed_post_body_required', 400, 'Write something before saving.'],
      ['feed_post_body_too_long', 400, 'Keep your thoughts to 3,000 characters or fewer.'],
      ['feed_interaction_unavailable', 404, 'This post isn’t available.'],
    ] as const) {
      const { deps } = setup()
      deps.service.updatePost = failing(code)
      const response = await createMobilePostMenu(deps).posts(USER, json('posts', { action: 'edit', postId: POST_ID, body: 'Text' }))
      expect(response.status).toBe(status)
      expect((await errorOf(response)).message).toBe(message)
      expect(deps.flagForReview).not.toHaveBeenCalled()
    }
  })
})

describe('keptMentions', () => {
  it('keeps a member or organization tag only while "@<name>" is still in the text', () => {
    expect(keptMentions(post(), 'Hi @Placeholder Lines')).toEqual({ mentionProfileIds: [], organizationMentionIds: [COMPANY] })
    expect(keptMentions(post({ mentions: undefined, organizationMentions: undefined }), 'Hi')).toEqual({ mentionProfileIds: [], organizationMentionIds: [] })
  })
})

describe('DELETE /posts/:id and POST /posts/:id/restore', () => {
  it('deletes and restores with the website service for the member', async () => {
    const { deps, menu } = setup()
    const deleted = await menu.remove(USER, POST_ID)
    expect(await deleted.json()).toEqual({ deleted: true })
    expect(deps.service.deletePost).toHaveBeenCalledWith(USER.id, POST_ID)
    const restored = await menu.restore(USER, POST_ID)
    expect(await restored.json()).toEqual({ restored: true })
    expect(deps.service.restoreDeletedPost).toHaveBeenCalledWith(USER.id, POST_ID)
  })

  it('refuses a post that is not the member’s to delete or restore', async () => {
    const { deps } = setup()
    deps.service.deletePost = failing('feed_post_delete_forbidden')
    deps.service.restoreDeletedPost = failing('feed_post_restore_unavailable')
    const menu = createMobilePostMenu(deps)
    const deleted = await menu.remove(USER, POST_ID)
    expect(deleted.status).toBe(403)
    expect((await errorOf(deleted)).code).toBe('not_permitted')
    const restored = await menu.restore(USER, POST_ID)
    expect(restored.status).toBe(404)
    expect((await errorOf(restored)).message).toBe('This post can no longer be restored.')
    deps.service.restoreDeletedPost = failing('feed_post_restore_organization_forbidden')
    expect((await createMobilePostMenu(deps).restore(USER, POST_ID)).status).toBe(403)
    expect((await menu.remove(USER, 'nope')).status).toBe(404)
  })
})

describe('POST /posts/:id/save and /hide', () => {
  it('saves, unsaves, hides and shows again', async () => {
    const { deps, menu } = setup()
    expect(await (await menu.save(USER, POST_ID, json(`posts/${POST_ID}/save`, { saved: true }))).json()).toEqual({ saved: true })
    expect(await (await menu.save(USER, POST_ID, json(`posts/${POST_ID}/save`, { saved: false }))).json()).toEqual({ saved: false })
    expect(deps.service.setSaved.mock.calls).toEqual([[USER.id, POST_ID, true], [USER.id, POST_ID, false]])
    expect(await (await menu.hide(USER, POST_ID, json(`posts/${POST_ID}/hide`, { hidden: true }))).json()).toEqual({ hidden: true })
    expect(await (await menu.hide(USER, POST_ID, json(`posts/${POST_ID}/hide`, { hidden: false }))).json()).toEqual({ hidden: false })
    expect(deps.service.setHidden.mock.calls).toEqual([[USER.id, POST_ID, true], [USER.id, POST_ID, false]])
  })

  it('refuses hiding the member’s own post with the website’s words, and a post they can’t see', async () => {
    const { deps } = setup()
    deps.service.setHidden = failing('feed_hide_own_post')
    deps.service.setSaved = failing('feed_interaction_unavailable')
    const menu = createMobilePostMenu(deps)
    const hidden = await menu.hide(USER, POST_ID, json(`posts/${POST_ID}/hide`, { hidden: true }))
    expect(hidden.status).toBe(403)
    expect((await errorOf(hidden)).message).toBe('You cannot hide your own post. Delete it instead if you no longer want it shown.')
    expect((await menu.save(USER, POST_ID, json(`posts/${POST_ID}/save`, { saved: true }))).status).toBe(404)
  })

  it('refuses a malformed body', async () => {
    const { deps, menu } = setup()
    expect((await menu.save(USER, POST_ID, json(`posts/${POST_ID}/save`, { saved: 'yes' }))).status).toBe(400)
    expect((await menu.hide(USER, POST_ID, json(`posts/${POST_ID}/hide`, {}))).status).toBe(400)
    expect(deps.service.setSaved).not.toHaveBeenCalled()
    expect(deps.service.setHidden).not.toHaveBeenCalled()
  })
})

describe('POST /posts/:id/mute', () => {
  it('mutes and unmutes the author of a member’s post', async () => {
    const { deps, menu } = setup()
    expect(await (await menu.mute(USER, POST_ID, json(`posts/${POST_ID}/mute`, { muted: true }))).json()).toEqual({ muted: true, target: 'member' })
    expect(deps.mutes.muteProfile).toHaveBeenCalledWith(USER.id, AUTHOR)
    expect(await (await menu.mute(USER, POST_ID, json(`posts/${POST_ID}/mute`, { muted: false }))).json()).toEqual({ muted: false, target: 'member' })
    expect(deps.mutes.unmuteTarget).toHaveBeenCalledWith(USER.id, { profileId: AUTHOR })
    expect(deps.mutes.muteOrganization).not.toHaveBeenCalled()
  })

  it('mutes the organization of an organization post, as the website card does', async () => {
    const { deps, menu } = setup({ post: post({ organization: { id: COMPANY, slug: 'placeholder-lines', name: 'Placeholder Lines', logoUrl: null } }) })
    expect(await (await menu.mute(USER, POST_ID, json(`posts/${POST_ID}/mute`, { muted: true }))).json()).toEqual({ muted: true, target: 'organization' })
    expect(deps.mutes.muteOrganization).toHaveBeenCalledWith(USER.id, COMPANY)
    await menu.mute(USER, POST_ID, json(`posts/${POST_ID}/mute`, { muted: false }))
    expect(deps.mutes.unmuteTarget).toHaveBeenCalledWith(USER.id, { companyId: COMPANY })
    expect(deps.mutes.muteProfile).not.toHaveBeenCalled()
  })

  it('refuses the member’s own post, and a post they can’t see', async () => {
    for (const own of [post({ viewerOwns: true }), post({ viewerCanDelete: true })]) {
      const { deps, menu } = setup({ post: own })
      const response = await menu.mute(USER, POST_ID, json(`posts/${POST_ID}/mute`, { muted: true }))
      expect(response.status).toBe(403)
      expect(deps.mutes.muteProfile).not.toHaveBeenCalled()
    }
    const { deps, menu } = setup({ post: null })
    expect((await menu.mute(USER, POST_ID, json(`posts/${POST_ID}/mute`, { muted: true }))).status).toBe(404)
    expect(deps.mutes.muteProfile).not.toHaveBeenCalled()
  })
})

describe('GET /posts/saved', () => {
  it('lists the website’s saved posts for the member, in the app’s post shape', async () => {
    const { deps, queries, menu } = setup()
    const body = await (await menu.saved(USER)).json() as { posts: Array<{ id: string; viewer: { saved: boolean } }> }
    expect(deps.feedQueriesFor).toHaveBeenCalledWith(USER)
    expect(queries.getSavedPosts).toHaveBeenCalledTimes(1)
    expect(body.posts).toHaveLength(1)
    expect(body.posts[0]).toMatchObject({ id: POST_ID, viewer: { saved: true } })
  })
})
