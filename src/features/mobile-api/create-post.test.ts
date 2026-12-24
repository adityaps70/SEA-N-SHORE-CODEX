import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { FeedPost } from '@/features/feed/types'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import { createMobileCreatePost, MOBILE_POST_BODY_MAX_BYTES } from './create-post'

const member: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'member@example.org' }
const author = { id: member.id, slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, headline: 'Second Officer', rank: null, currentCompany: null }
const NEW_POST = '00000000-0000-4000-8000-0000000000b1'
const UPLOAD_POST = '00000000-0000-4000-8000-0000000000c1'
const allow: AutomatedModerationAssessment = { decision: 'allow', category: null, reason: null, ruleIds: [] }
const block: AutomatedModerationAssessment = { decision: 'block', category: 'abuse', reason: 'r', ruleIds: ['x'] } as unknown as AutomatedModerationAssessment

function feedPost(id: string): FeedPost {
  return {
    id, category: 'technical_discussion', body: 'Fair winds', postType: 'standard', createdAt: '2026-12-18T08:00:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z', author, media: null, poll: null, reactionCount: 0, viewerReaction: null, likeCount: 0,
    viewerLiked: false, commentCount: 0, viewerSaved: false, comments: [],
  } as FeedPost
}

function setup(options: { assessment?: AutomatedModerationAssessment; verify?: () => Promise<void>; create?: () => Promise<string>; shown?: boolean } = {}) {
  const deps = {
    feedQueriesFor: vi.fn(() => ({ getPostById: vi.fn(async (id: string) => options.shown === false ? null : feedPost(id)) })),
    videos: { videoUrl: () => null, posterUrls: async () => new Map() } as never,
    createUpload: vi.fn(async (input: { profileId: string; postId: string; mimeType: string; size: number }) => ({
      ...input, storagePath: `posts/${input.profileId}/${input.postId}/x.jpg`, uploadUrl: 'https://upload.example/signed',
    })),
    verifyUpload: vi.fn(options.verify ?? (async () => undefined)),
    createStandardPost: vi.fn(options.create ?? (async (_actor: string, post: { id?: string }) => post.id ?? NEW_POST)),
    createPollPost: vi.fn(options.create ?? (async () => NEW_POST)),
    assessText: vi.fn(() => options.assessment ?? allow),
    moderationBlockMessage: () => 'Website safety words.',
    flagForReview: vi.fn(async () => undefined),
    messageForErrorCode: (code: string) => `Website words for ${code}.`,
    newId: () => UPLOAD_POST,
  }
  return { deps, api: createMobileCreatePost(deps) }
}

const json = (path: string, body: unknown) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})
type Answer = { post?: { id: string }; postId?: string; uploads?: Array<Record<string, unknown>>; error?: { code: string; message: string } }
const read = async (response: Response) => ({ status: response.status, body: await response.json() as Answer })

describe('mobile photo uploads', () => {
  it('signs one upload per photo under one new post id', async () => {
    const { api, deps } = setup()
    const { status, body } = await read(await api.uploads(member, json('posts/uploads', { photos: [{ mimeType: 'image/jpeg', size: 1000 }, { mimeType: 'image/png', size: 2000 }] })))
    expect(status).toBe(200)
    expect(body.postId).toBe(UPLOAD_POST)
    expect(body.uploads).toHaveLength(2)
    expect(body.uploads?.[0]).toEqual({ storagePath: `posts/${member.id}/${UPLOAD_POST}/x.jpg`, uploadUrl: 'https://upload.example/signed', mimeType: 'image/jpeg', size: 1000 })
    expect(deps.createUpload).toHaveBeenCalledWith({ profileId: member.id, postId: UPLOAD_POST, mimeType: 'image/png', size: 2000 })
  })

  it('refuses videos, PDFs, photos over 5 MB and more than 10 photos', async () => {
    const { api, deps } = setup()
    for (const photos of [
      [{ mimeType: 'video/mp4', size: 1000 }],
      [{ mimeType: 'application/pdf', size: 1000 }],
      [{ mimeType: 'image/jpeg', size: 5 * 1024 * 1024 + 1 }],
      Array.from({ length: 11 }, () => ({ mimeType: 'image/jpeg', size: 1000 })),
      [],
    ]) expect((await api.uploads(member, json('posts/uploads', { photos }))).status).toBe(400)
    expect(deps.createUpload).not.toHaveBeenCalled()
  })
})

describe('mobile create post', () => {
  it('publishes a text post as the member, members-only by default, and returns it as the feed shows it', async () => {
    const { api, deps } = setup()
    const { status, body } = await read(await api.create(member, json('posts', { category: 'career_advice', body: '  Fair winds  ' })))
    expect(status).toBe(201)
    expect(deps.createStandardPost).toHaveBeenCalledWith(member.id, { category: 'career_advice', body: 'Fair winds', audience: 'members' })
    expect(deps.flagForReview).toHaveBeenCalledWith('post', NEW_POST, allow)
    expect(body.post?.id).toBe(NEW_POST)
  })

  it('publishes photos after checking each upload is the member’s own and stored, in the order sent', async () => {
    const { api, deps } = setup()
    const items = [
      { storagePath: 'posts/a.jpg', mimeType: 'image/jpeg', size: 100, altText: 'Deck at dawn' },
      { storagePath: 'posts/b.webp', mimeType: 'image/webp', size: 200 },
    ]
    const { status } = await read(await api.create(member, json('posts', { category: 'achievement', body: 'Sign-off day', audience: 'anyone', photos: { postId: UPLOAD_POST, items } })))
    expect(status).toBe(201)
    expect(deps.verifyUpload).toHaveBeenCalledTimes(2)
    expect(deps.verifyUpload).toHaveBeenCalledWith({ profileId: member.id, postId: UPLOAD_POST, storagePath: 'posts/b.webp', mimeType: 'image/webp', size: 200, pageCount: null })
    expect(deps.createStandardPost).toHaveBeenCalledWith(member.id, {
      id: UPLOAD_POST, category: 'achievement', body: 'Sign-off day', audience: 'anyone',
      media: [
        { storagePath: 'posts/a.jpg', mimeType: 'image/jpeg', altText: 'Deck at dawn', position: 0, fileName: 'photo-1.jpg', pageCount: null },
        { storagePath: 'posts/b.webp', mimeType: 'image/webp', altText: null, position: 1, fileName: 'photo-2.webp', pageCount: null },
      ],
    })
    expect(deps.assessText).toHaveBeenCalledWith(['Sign-off day', 'Deck at dawn', ''])
  })

  it('says so when a photo did not upload, and publishes nothing', async () => {
    const { api, deps } = setup({ verify: async () => { throw new Error('feed_media_object_missing') } })
    const { status, body } = await read(await api.create(member, json('posts', { category: 'achievement', body: 'x', photos: { postId: UPLOAD_POST, items: [{ storagePath: 'p', mimeType: 'image/jpeg', size: 1 }] } })))
    expect(status).toBe(400)
    expect(body.error?.message).toMatch(/didn’t finish uploading/)
    expect(deps.createStandardPost).not.toHaveBeenCalled()
  })

  it('publishes a poll with the website’s option rules, and refuses a poll with photos', async () => {
    const { api, deps } = setup()
    expect((await api.create(member, json('posts', { category: 'technical_discussion', body: 'Which?', poll: { options: ['Port', ' port ', 'Starboard', ''] } }))).status).toBe(201)
    expect(deps.createPollPost).toHaveBeenCalledWith(member.id, { category: 'technical_discussion', body: 'Which?', audience: 'members', pollOptions: ['Port', 'Starboard'] })
    expect(deps.assessText).toHaveBeenCalledWith(['Which?', 'Port', 'Starboard'])

    const one = await read(await api.create(member, json('posts', { category: 'technical_discussion', body: 'Which?', poll: { options: ['Port', 'port'] } })))
    expect(one).toMatchObject({ status: 400, body: { error: { code: 'invalid_request', message: 'Add at least two distinct poll options.' } } })
    const mixed = await api.create(member, json('posts', { category: 'technical_discussion', body: 'Which?', poll: { options: ['A', 'B'] }, photos: { postId: UPLOAD_POST, items: [{ storagePath: 'p', mimeType: 'image/jpeg', size: 1 }] } }))
    expect(mixed.status).toBe(400)
  })

  it('answers with the website’s words for empty or long text and a missing topic', async () => {
    const { api, deps } = setup()
    expect((await read(await api.create(member, json('posts', { category: 'achievement', body: '   ' })))).body.error?.message).toBe('Write something before posting.')
    expect((await read(await api.create(member, json('posts', { category: 'achievement', body: 'x'.repeat(5001) })))).body.error?.message).toBe('Keep posts to 5,000 characters or fewer.')
    expect((await read(await api.create(member, json('posts', { category: 'nope', body: 'x' })))).body.error?.message).toBe('Choose a topic for your post.')
    expect(deps.createStandardPost).not.toHaveBeenCalled()
  })

  it('accepts a full-length post with full photo descriptions, which the default 16 KB limit would refuse', async () => {
    const { api } = setup()
    const items = Array.from({ length: 10 }, (_, n) => ({ storagePath: `p${n}`, mimeType: 'image/jpeg', size: 1, altText: '⚓'.repeat(300) }))
    const payload = { category: 'achievement', body: '⚓'.repeat(5000), photos: { postId: UPLOAD_POST, items } }
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(16 * 1024)
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(MOBILE_POST_BODY_MAX_BYTES)
    expect((await api.create(member, json('posts', payload))).status).toBe(201)
  })

  it('stores nothing the safety filter refuses', async () => {
    const { api, deps } = setup({ assessment: block })
    expect(await read(await api.create(member, json('posts', { category: 'achievement', body: 'bad' })))).toEqual({ status: 403, body: { error: { code: 'content_blocked', message: 'Website safety words.' } } })
    expect(deps.createStandardPost).not.toHaveBeenCalled()
  })

  it('turns the posting quota and an unready member into their own errors, never 401', async () => {
    const quota = setup({ create: async () => { throw new Error('feed_post_rate_limited') } })
    expect(await read(await quota.api.create(member, json('posts', { category: 'achievement', body: 'x' })))).toEqual({ status: 429, body: { error: { code: 'rate_limited', message: 'Website words for feed_post_rate_limited.' } } })
    const unready = setup({ create: async () => { throw new Error('feed_interaction_unavailable') } })
    expect((await unready.api.create(member, json('posts', { category: 'achievement', body: 'x' }))).status).toBe(403)
    const other = setup({ create: async () => { throw new Error('boom') } })
    await expect(other.api.create(member, json('posts', { category: 'achievement', body: 'x' }))).rejects.toThrow('boom')
  })
})

describe('mobile create post in a community (batch 4)', () => {
  const GROUP = '00000000-0000-4000-8000-0000000000d1'
  const failing = (code: string) => async () => { throw new Error(code) }

  it('passes the community to the website’s post service for text and poll posts', async () => {
    const { api, deps } = setup()
    expect((await api.create(member, json('posts', { category: 'career_advice', body: 'Hello crew', groupId: GROUP }))).status).toBe(201)
    expect(deps.createStandardPost).toHaveBeenCalledWith(member.id, { category: 'career_advice', body: 'Hello crew', audience: 'members', groupId: GROUP })
    expect((await api.create(member, json('posts', { category: 'career_advice', body: 'Which?', groupId: GROUP, poll: { options: ['A', 'B'] } }))).status).toBe(201)
    expect(deps.createPollPost).toHaveBeenCalledWith(member.id, { category: 'career_advice', body: 'Which?', audience: 'members', groupId: GROUP, pollOptions: ['A', 'B'] })
  })

  it('passes the community with photos', async () => {
    const { api, deps } = setup()
    const photos = { postId: UPLOAD_POST, items: [{ storagePath: `posts/${member.id}/${UPLOAD_POST}/x.jpg`, mimeType: 'image/jpeg', size: 1000 }] }
    expect((await api.create(member, json('posts', { category: 'career_advice', body: 'Deck view', groupId: GROUP, photos }))).status).toBe(201)
    expect(deps.createStandardPost).toHaveBeenCalledWith(member.id, expect.objectContaining({ id: UPLOAD_POST, groupId: GROUP }))
  })

  it('leaves groupId out when the body has none, null or an empty value', async () => {
    const { api, deps } = setup()
    for (const groupId of [undefined, null, '']) {
      await api.create(member, json('posts', { category: 'career_advice', body: 'Fair winds', groupId }))
    }
    for (const [, post] of deps.createStandardPost.mock.calls) expect(post).not.toHaveProperty('groupId')
  })

  it('refuses a malformed community id with the website’s words', async () => {
    const { api, deps } = setup()
    const { status, body } = await read(await api.create(member, json('posts', { category: 'career_advice', body: 'Hi', groupId: 'not-a-group' })))
    expect(status).toBe(400)
    expect(body.error).toEqual({ code: 'invalid_request', message: 'Choose the group again.' })
    expect(deps.createStandardPost).not.toHaveBeenCalled()
  })

  it('answers 404 for a community that is gone and 403 for a non-member, never 401', async () => {
    const gone = setup({ create: failing('feed_group_unavailable') })
    const goneAnswer = await read(await gone.api.create(member, json('posts', { category: 'career_advice', body: 'Hi', groupId: GROUP })))
    expect(goneAnswer.status).toBe(404)
    expect(goneAnswer.body.error?.code).toBe('not_found')
    const outsider = setup({ create: failing('feed_group_post_forbidden') })
    const outsiderAnswer = await read(await outsider.api.create(member, json('posts', { category: 'career_advice', body: 'Hi', groupId: GROUP })))
    expect(outsiderAnswer.status).toBe(403)
    expect(outsiderAnswer.body.error).toEqual({ code: 'not_permitted', message: 'Join this community to post in it.' })
    expect(outsider.deps.flagForReview).not.toHaveBeenCalled()
  })
})
