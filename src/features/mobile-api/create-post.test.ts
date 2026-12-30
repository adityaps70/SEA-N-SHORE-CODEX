import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { FeedPost } from '@/features/feed/types'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import type { CheckedPostMediaUploadBatch, CheckedPostVideoPosterUpload } from '@/features/feed/media-upload-rules'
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

function setup(options: {
  assessment?: AutomatedModerationAssessment
  verify?: () => Promise<void>
  create?: () => Promise<string>
  shown?: boolean
  createUploads?: () => Promise<{ ok: false; error: string }>
  discard?: () => Promise<{ ok: false; error: string }>
  videoConversion?: boolean
} = {}) {
  const deps = {
    feedQueriesFor: vi.fn(() => ({ getPostById: vi.fn(async (id: string) => options.shown === false ? null : feedPost(id)) })),
    videos: { videoUrl: () => null, posterUrls: async () => new Map() } as never,
    createUpload: vi.fn(async (input: { profileId: string; postId: string; mimeType: string; size: number }) => ({
      ...input, storagePath: `posts/${input.profileId}/${input.postId}/x.jpg`, uploadUrl: 'https://upload.example/signed',
    })),
    verifyUpload: vi.fn(options.verify ?? (async () => undefined)),
    createUploads: vi.fn(options.createUploads ?? (async (profileId: string, batch: CheckedPostMediaUploadBatch) => ({
      ok: true as const,
      uploads: batch.files.map((file, n) => ({
        postId: batch.postId ?? UPLOAD_POST, storagePath: `${profileId}/${batch.postId ?? UPLOAD_POST}/f${n}`, mimeType: file.mimeType, size: file.size, uploadUrl: 'https://upload.example/signed',
      })),
    }))),
    createPosterUpload: vi.fn(async (_profileId: string, poster: CheckedPostVideoPosterUpload) => ({ ok: true as const, uploadUrl: 'https://upload.example/poster', posterPath: poster.posterPath })),
    discardUpload: vi.fn(options.discard ?? (async () => ({ ok: true as const }))),
    createStandardPost: vi.fn(options.create ?? (async (_actor: string, post: { id?: string }) => post.id ?? NEW_POST)),
    createPollPost: vi.fn(options.create ?? (async () => NEW_POST)),
    assessText: vi.fn(() => options.assessment ?? allow),
    moderationBlockMessage: () => 'Website safety words.',
    flagForReview: vi.fn(async () => undefined),
    messageForErrorCode: (code: string) => `Website words for ${code}.`,
    newId: () => UPLOAD_POST,
    ...(options.videoConversion === undefined ? {} : { videoConversionEnabled: () => options.videoConversion === true }),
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

describe('mobile create post as an organization (C1)', () => {
  const COMPANY = '00000000-0000-4000-8000-0000000000e1'
  const GROUP = '00000000-0000-4000-8000-0000000000d1'
  const failing = (code: string) => async () => { throw new Error(code) }

  it('passes the organization to the website’s post service for text, poll and media posts', async () => {
    const { api, deps } = setup()
    expect((await api.create(member, json('posts', { category: 'career_advice', body: 'Hiring', audience: 'anyone', companyId: COMPANY }))).status).toBe(201)
    expect(deps.createStandardPost).toHaveBeenLastCalledWith(member.id, { category: 'career_advice', body: 'Hiring', audience: 'anyone', companyId: COMPANY })
    expect((await api.create(member, json('posts', { category: 'career_advice', body: 'Which?', companyId: COMPANY, poll: { options: ['A', 'B'] } }))).status).toBe(201)
    expect(deps.createPollPost).toHaveBeenCalledWith(member.id, { category: 'career_advice', body: 'Which?', audience: 'members', companyId: COMPANY, pollOptions: ['A', 'B'] })
    const media = { postId: UPLOAD_POST, items: [{ storagePath: `posts/${member.id}/${UPLOAD_POST}/x.jpg`, mimeType: 'image/jpeg', size: 1000 }] }
    expect((await api.create(member, json('posts', { category: 'career_advice', body: 'Deck view', companyId: COMPANY, media }))).status).toBe(201)
    expect(deps.createStandardPost).toHaveBeenLastCalledWith(member.id, expect.objectContaining({ id: UPLOAD_POST, companyId: COMPANY }))
  })

  it('allows an organization post inside a community, as the website does', async () => {
    const { api, deps } = setup()
    expect((await api.create(member, json('posts', { category: 'career_advice', body: 'Hello crew', groupId: GROUP, companyId: COMPANY }))).status).toBe(201)
    expect(deps.createStandardPost).toHaveBeenCalledWith(member.id, { category: 'career_advice', body: 'Hello crew', audience: 'members', groupId: GROUP, companyId: COMPANY })
  })

  it('posts as the member when companyId is missing, null or empty: the answer old builds get is unchanged', async () => {
    const { api, deps } = setup()
    for (const companyId of [undefined, null, '']) {
      expect((await api.create(member, json('posts', { category: 'career_advice', body: 'Fair winds', companyId }))).status).toBe(201)
    }
    for (const [, post] of deps.createStandardPost.mock.calls) {
      expect(post).toEqual({ category: 'career_advice', body: 'Fair winds', audience: 'members' })
    }
  })

  it('refuses an id that is not one with the website’s words, and publishes nothing', async () => {
    const { api, deps } = setup()
    for (const companyId of ['not-an-organization', 42, { id: COMPANY }]) {
      const { status, body } = await read(await api.create(member, json('posts', { category: 'career_advice', body: 'Hi', companyId })))
      expect(status).toBe(400)
      expect(body.error).toEqual({ code: 'invalid_request', message: 'Choose who this post is from again.' })
    }
    expect(deps.createStandardPost).not.toHaveBeenCalled()
  })

  it('answers 403 with the website’s words when the member may no longer post for the organization, never 401', async () => {
    const refused = setup({ create: failing('feed_organization_post_forbidden') })
    const answer = await read(await refused.api.create(member, json('posts', { category: 'career_advice', body: 'Hi', companyId: COMPANY })))
    expect(answer.status).toBe(403)
    expect(answer.body.error).toEqual({
      code: 'not_permitted',
      message: 'You can no longer post for this organization. Choose "Yourself" under "Post as", or ask an organization admin for a content role.',
    })
    expect(refused.deps.flagForReview).not.toHaveBeenCalled()
  })
})

const VIDEO_OBJECT = '00000000-0000-4000-8000-0000000000d1'
const VIDEO_PATH = `${member.id}/${UPLOAD_POST}/${VIDEO_OBJECT}.mp4`
const MB = 1024 * 1024

describe('mobile video and document uploads (batch 6)', () => {
  it('signs one video, one PDF with its page count, or up to 10 photos, by the website’s rules', async () => {
    const { api, deps } = setup()
    const video = await read(await api.uploads(member, json('posts/uploads', { files: [{ mimeType: 'video/mp4', size: 90 * MB }] })))
    expect(video.status).toBe(200)
    expect(video.body).toEqual({ postId: UPLOAD_POST, uploads: [{ storagePath: `${member.id}/${UPLOAD_POST}/f0`, uploadUrl: 'https://upload.example/signed', mimeType: 'video/mp4', size: 90 * MB }] })
    expect(deps.createUploads).toHaveBeenCalledWith(member.id, { ok: true, postId: undefined, files: [{ mimeType: 'video/mp4', size: 90 * MB }] })

    expect((await api.uploads(member, json('posts/uploads', { files: [{ mimeType: 'application/pdf', size: 2 * MB, pageCount: 12 }] }))).status).toBe(200)
    const photos = Array.from({ length: 10 }, () => ({ mimeType: 'image/webp', size: 1000 }))
    expect((await api.uploads(member, json('posts/uploads', { files: photos, postId: UPLOAD_POST }))).status).toBe(200)
    expect(deps.createUploads).toHaveBeenLastCalledWith(member.id, expect.objectContaining({ postId: UPLOAD_POST }))
    // The old photo-only shape is unchanged and never reaches the batch step.
    expect((await api.uploads(member, json('posts/uploads', { photos: [{ mimeType: 'image/jpeg', size: 1 }] }))).status).toBe(200)
    expect(deps.createUploads).toHaveBeenCalledTimes(3)
  })

  it('answers with the website’s words for a file it would refuse, and signs nothing', async () => {
    const { api, deps } = setup()
    const refused = async (body: unknown) => read(await api.uploads(member, json('posts/uploads', body)))
    expect((await refused({ files: [{ mimeType: 'video/mp4', size: 100 * MB + 1 }] })).body.error).toEqual({ code: 'invalid_request', message: 'Videos must be 100 MB or smaller.' })
    expect((await refused({ files: [{ mimeType: 'application/pdf', size: 25 * MB + 1, pageCount: 1 }] })).body.error?.message).toBe('PDF documents must be 25 MB or smaller.')
    expect((await refused({ files: [{ mimeType: 'application/pdf', size: MB }] })).body.error?.message).toBe('PDF documents can have no more than 50 pages.')
    expect((await refused({ files: [{ mimeType: 'application/pdf', size: MB, pageCount: 51 }] })).status).toBe(400)
    expect((await refused({ files: [{ mimeType: 'video/mp4', size: MB }, { mimeType: 'image/jpeg', size: 1 }] })).body.error?.message).toBe('Choose up to 10 photos, or attach one video or one PDF document.')
    expect((await refused({ files: [{ mimeType: 'image/gif', size: 1 }] })).body.error?.message).toBe('Choose a JPEG, PNG, WebP, MP4, WebM, or PDF file.')
    expect((await refused({ files: [{ mimeType: 'image/jpeg', size: 5 * MB + 1 }] })).body.error?.message).toBe('Images must be 5 MiB or smaller.')
    expect((await refused({ files: Array.from({ length: 11 }, () => ({ mimeType: 'image/jpeg', size: 1 })) })).status).toBe(400)
    expect((await refused({ files: [] })).status).toBe(400)
    expect((await refused({ files: [{ mimeType: 'video/mp4', size: 1, fileName: 'x.mp4' }] })).status).toBe(400)
    expect(deps.createUploads).not.toHaveBeenCalled()
  })

  it('answers 503 when the website could not sign the upload', async () => {
    const { api } = setup({ createUploads: async () => ({ ok: false, error: 'We could not prepare your media upload. Please try again.' }) })
    const { status, body } = await read(await api.uploads(member, json('posts/uploads', { files: [{ mimeType: 'video/webm', size: 1 }] })))
    expect(status).toBe(503)
    expect(body.error).toEqual({ code: 'temporarily_unavailable', message: 'We could not prepare your media upload. Please try again.' })
  })

  it('signs a poster only for the member’s own video, a JPEG of up to 512 KB', async () => {
    const { api, deps } = setup()
    const own = await api.posterUpload(member, json('posts/uploads/poster', { videoStoragePath: VIDEO_PATH, size: 4000 }))
    expect(own.status).toBe(200)
    expect(await own.json()).toEqual({ uploadUrl: 'https://upload.example/poster', posterPath: `${member.id}/${UPLOAD_POST}/${VIDEO_OBJECT}.poster.jpg` })
    expect(deps.createPosterUpload).toHaveBeenCalledWith(member.id, expect.objectContaining({ videoStoragePath: VIDEO_PATH, size: 4000 }))

    const other = VIDEO_PATH.replace(member.id, '00000000-0000-4000-8000-0000000000e1')
    expect((await read(await api.posterUpload(member, json('posts/uploads/poster', { videoStoragePath: other, size: 4000 })))).body.error?.code).toBe('not_permitted')
    expect((await api.posterUpload(member, json('posts/uploads/poster', { videoStoragePath: VIDEO_PATH.replace('.mp4', '.jpg'), size: 1 }))).status).toBe(400)
    expect((await api.posterUpload(member, json('posts/uploads/poster', { videoStoragePath: VIDEO_PATH, size: 512 * 1024 + 1 }))).status).toBe(400)
    expect(deps.createPosterUpload).toHaveBeenCalledTimes(1)
  })

  it('discards an upload the member took out, with the website’s rules', async () => {
    const { api, deps } = setup()
    const media = { postId: UPLOAD_POST, storagePath: VIDEO_PATH, mimeType: 'video/mp4' }
    expect(await (await api.discardUpload(member, json('posts/uploads/discard', media))).json()).toEqual({ discarded: true })
    expect(deps.discardUpload).toHaveBeenCalledWith(member.id, { ok: true, ...media })
    expect((await api.discardUpload(member, json('posts/uploads/discard', { ...media, mimeType: 'text/plain' }))).status).toBe(400)

    const invalid = setup({ discard: async () => ({ ok: false, error: 'Invalid media.' }) })
    expect((await invalid.api.discardUpload(member, json('posts/uploads/discard', media))).status).toBe(400)
    const failed = setup({ discard: async () => ({ ok: false, error: 'We could not remove this media.' }) })
    expect((await failed.api.discardUpload(member, json('posts/uploads/discard', media))).status).toBe(503)
  })
})

describe('mobile video and document posts (batch 6)', () => {
  it('publishes a video after the website’s stored-file check', async () => {
    const { api, deps } = setup()
    const media = { postId: UPLOAD_POST, items: [{ storagePath: VIDEO_PATH, mimeType: 'video/mp4', size: 90 * MB, altText: 'Mooring' }] }
    expect((await api.create(member, json('posts', { category: 'achievement', body: 'Berthing', media }))).status).toBe(201)
    expect(deps.verifyUpload).toHaveBeenCalledWith({ profileId: member.id, postId: UPLOAD_POST, storagePath: VIDEO_PATH, mimeType: 'video/mp4', size: 90 * MB, pageCount: null })
    expect(deps.createStandardPost).toHaveBeenCalledWith(member.id, {
      id: UPLOAD_POST, category: 'achievement', body: 'Berthing', audience: 'members',
      media: [{ storagePath: VIDEO_PATH, mimeType: 'video/mp4', altText: 'Mooring', position: 0, fileName: 'video-1.mp4', pageCount: null }],
    })
  })

  it('publishes a PDF with its file name and page count, which the website checks against the stored file', async () => {
    const { api, deps } = setup()
    const path = `${member.id}/${UPLOAD_POST}/${VIDEO_OBJECT}.pdf`
    const media = { postId: UPLOAD_POST, items: [{ storagePath: path, mimeType: 'application/pdf', size: MB, fileName: 'Stability booklet.pdf', pageCount: 12 }] }
    expect((await api.create(member, json('posts', { category: 'technical_discussion', body: 'Notes', media }))).status).toBe(201)
    expect(deps.verifyUpload).toHaveBeenCalledWith(expect.objectContaining({ storagePath: path, pageCount: 12 }))
    expect(deps.createStandardPost).toHaveBeenCalledWith(member.id, expect.objectContaining({
      media: [{ storagePath: path, mimeType: 'application/pdf', altText: null, position: 0, fileName: 'Stability booklet.pdf', pageCount: 12 }],
    }))
  })

  it('refuses what the website refuses: a PDF without its page count, a video with photos, media twice, media in a poll', async () => {
    const { api, deps } = setup()
    const pdf = { storagePath: 'p.pdf', mimeType: 'application/pdf', size: 1 }
    expect((await read(await api.create(member, json('posts', { category: 'achievement', body: 'x', media: { postId: UPLOAD_POST, items: [pdf] } })))).body.error?.message).toBe('PDF page count is required.')
    const mixed = [{ storagePath: 'v.mp4', mimeType: 'video/mp4', size: 1 }, { storagePath: 'a.jpg', mimeType: 'image/jpeg', size: 1 }]
    expect((await api.create(member, json('posts', { category: 'achievement', body: 'x', media: { postId: UPLOAD_POST, items: mixed } }))).status).toBe(400)
    const photo = { postId: UPLOAD_POST, items: [{ storagePath: 'a.jpg', mimeType: 'image/jpeg', size: 1 }] }
    expect((await api.create(member, json('posts', { category: 'achievement', body: 'x', media: photo, photos: photo }))).status).toBe(400)
    expect((await api.create(member, json('posts', { category: 'achievement', body: 'x', poll: { options: ['A', 'B'] }, media: photo }))).status).toBe(400)
    expect(deps.createStandardPost).not.toHaveBeenCalled()
    expect(deps.createPollPost).not.toHaveBeenCalled()
  })

  it('says the video or document did not upload when the stored file fails the website’s check', async () => {
    const { api, deps } = setup({ verify: async () => { throw new Error('feed_media_document_page_mismatch') } })
    const media = { postId: UPLOAD_POST, items: [{ storagePath: 'p.pdf', mimeType: 'application/pdf', size: 1, pageCount: 3 }] }
    const { status, body } = await read(await api.create(member, json('posts', { category: 'achievement', body: 'x', media })))
    expect(status).toBe(400)
    expect(body.error?.message).toBe('Your video or document didn’t finish uploading. Add it again and post.')
    expect(deps.createStandardPost).not.toHaveBeenCalled()
  })
})

describe('mobile iPhone video uploads (Dec 2026, behind FEED_VIDEO_CONVERSION_ENABLED)', () => {
  const mov = { mimeType: 'video/quicktime', size: 150 * MB, durationSeconds: 95.2, width: 1080, height: 1920 }

  it('switch off (or not given): refuses a MOV with the website’s words and signs nothing', async () => {
    for (const videoConversion of [undefined, false]) {
      const { api, deps } = setup(videoConversion === undefined ? {} : { videoConversion })
      const { status, body } = await read(await api.uploads(member, json('posts/uploads', { files: [mov] })))
      expect(status).toBe(400)
      expect(body.error).toEqual({ code: 'invalid_request', message: 'Choose a JPEG, PNG, WebP, MP4, WebM, or PDF file.' })
      expect(deps.createUploads).not.toHaveBeenCalled()
    }
  })

  it('switch on: signs one MOV up to 200 MB and passes on what the app read from it', async () => {
    const { api, deps } = setup({ videoConversion: true })
    const { status } = await read(await api.uploads(member, json('posts/uploads', { files: [mov] })))
    expect(status).toBe(200)
    expect(deps.createUploads).toHaveBeenCalledWith(member.id, {
      ok: true,
      postId: undefined,
      files: [{ mimeType: 'video/quicktime', size: 150 * MB, video: { durationSeconds: 95.2, width: 1080, height: 1920 } }],
    })
  })

  it('switch on: refuses over 200 MB, over 3 minutes, and MP4 over 100 MB, with the website’s words', async () => {
    const { api, deps } = setup({ videoConversion: true })
    const refused = async (file: unknown) => (await read(await api.uploads(member, json('posts/uploads', { files: [file] })))).body.error?.message
    expect(await refused({ ...mov, size: 200 * MB + 1 })).toBe('iPhone (MOV) videos must be 200 MB or smaller. MP4 and WebM videos must be 100 MB or smaller.')
    expect(await refused({ ...mov, durationSeconds: 200 })).toBe('Videos can be up to 3 minutes long. Trim this one and try again.')
    expect(await refused({ mimeType: 'video/mp4', size: 100 * MB + 1 })).toBe('Videos must be 100 MB or smaller.')
    expect(deps.createUploads).not.toHaveBeenCalled()
  })

  it('discards a MOV upload only while the switch is on', async () => {
    const discard = { postId: UPLOAD_POST, storagePath: `${member.id}/${UPLOAD_POST}/${VIDEO_OBJECT}.mov`, mimeType: 'video/quicktime' }
    const off = setup({ videoConversion: false })
    expect((await off.api.discardUpload(member, json('posts/uploads/discard', discard))).status).toBe(400)
    expect(off.deps.discardUpload).not.toHaveBeenCalled()
    const on = setup({ videoConversion: true })
    expect((await on.api.discardUpload(member, json('posts/uploads/discard', discard))).status).toBe(200)
  })
})
