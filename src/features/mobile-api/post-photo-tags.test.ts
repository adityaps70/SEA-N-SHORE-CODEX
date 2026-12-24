import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { FeedPost } from '@/features/feed/types'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import { createMobileCreatePost } from './create-post'
import { toMobilePost } from './feed'

/** Batch 6: people tagged in photos when posting, and shown on the post as the website shows them. */
const member: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'member@example.org' }
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const UPLOAD_POST = id(301)
const LEE = id(101)
const ALI = id(102)
const allow: AutomatedModerationAssessment = { decision: 'allow', category: null, reason: null, ruleIds: [] }
const author = { id: member.id, slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, headline: null, rank: null, currentCompany: null }
const errorOf = async (response: Response) => (await response.json() as { error: { code: string; message: string } }).error

function feedPost(overrides: Partial<FeedPost> = {}): FeedPost {
  return {
    id: UPLOAD_POST, category: 'general', body: 'Crew change', postType: 'standard', createdAt: '2026-12-10T08:00:00.000Z', updatedAt: '2026-12-10T08:00:00.000Z',
    author, media: null, poll: null, reactionCount: 0, viewerReaction: null, likeCount: 0, viewerLiked: false, commentCount: 0, viewerSaved: false, viewerOwns: true, comments: [],
    ...overrides,
  } as FeedPost
}

function setup() {
  const deps = {
    feedQueriesFor: vi.fn(() => ({ getPostById: vi.fn(async () => feedPost()) })),
    videos: { videoUrl: () => null, posterUrls: async () => new Map<string, string>() },
    createUpload: vi.fn(),
    verifyUpload: vi.fn(async () => undefined),
    createUploads: vi.fn(),
    createPosterUpload: vi.fn(),
    discardUpload: vi.fn(),
    createStandardPost: vi.fn<(actorId: string, post: object) => Promise<string>>(async () => UPLOAD_POST),
    createPollPost: vi.fn(async () => UPLOAD_POST),
    assessText: vi.fn(() => allow),
    moderationBlockMessage: () => 'Website safety words.',
    flagForReview: vi.fn(async () => undefined),
    messageForErrorCode: (code: string) => `Website words for ${code}.`,
    newId: () => UPLOAD_POST,
  }
  return { deps, api: createMobileCreatePost(deps) }
}

describe('POST /posts with people tagged in photos', () => {
  it('sends the tags of each photo to the website’s post service, as the website’s composer does', async () => {
    const { api, deps } = setup()
    const items = [
      { storagePath: 'posts/a.jpg', mimeType: 'image/jpeg', size: 100, taggedProfileIds: [LEE, ALI, LEE] },
      { storagePath: 'posts/b.webp', mimeType: 'image/webp', size: 200 },
    ]
    expect((await api.createFromBody(member, { category: 'achievement', body: 'Crew change', photos: { postId: UPLOAD_POST, items } })).status).toBe(201)
    expect(deps.createStandardPost.mock.calls[0]![1]).toMatchObject({ photoTags: [{ storagePath: 'posts/a.jpg', profileIds: [LEE, ALI] }] })
  })

  it('keeps tags on photos only, and sends no tags when nobody is tagged', async () => {
    const { api, deps } = setup()
    const video = { storagePath: 'posts/v.mp4', mimeType: 'video/mp4', size: 100, taggedProfileIds: [LEE] }
    expect((await api.createFromBody(member, { category: 'achievement', body: 'x', media: { postId: UPLOAD_POST, items: [video] } })).status).toBe(201)
    expect(deps.createStandardPost.mock.calls[0]![1]).not.toHaveProperty('photoTags')
    const photo = { storagePath: 'posts/a.jpg', mimeType: 'image/jpeg', size: 100, taggedProfileIds: [] }
    await api.createFromBody(member, { category: 'achievement', body: 'x', media: { postId: UPLOAD_POST, items: [photo] } })
    expect(deps.createStandardPost.mock.calls[1]![1]).not.toHaveProperty('photoTags')
  })

  it('refuses more than 20 people in a photo, or tags that are not ids, in the website’s words, and posts nothing', async () => {
    const { api, deps } = setup()
    const many = Array.from({ length: 21 }, (_, n) => id(1000 + n))
    const tooMany = await api.createFromBody(member, { category: 'achievement', body: 'x', photos: { postId: UPLOAD_POST, items: [{ storagePath: 'p', mimeType: 'image/jpeg', size: 1, taggedProfileIds: many }] } })
    expect(await errorOf(tooMany)).toEqual({ code: 'invalid_request', message: 'Tag no more than 20 people in a photo.' })
    const notIds = await api.createFromBody(member, { category: 'achievement', body: 'x', photos: { postId: UPLOAD_POST, items: [{ storagePath: 'p', mimeType: 'image/jpeg', size: 1, taggedProfileIds: ['lee'] }] } })
    expect(await errorOf(notIds)).toEqual({ code: 'invalid_request', message: 'Tag the people in your photos again.' })
    expect(deps.createStandardPost).not.toHaveBeenCalled()
  })
})

describe('photo tags on the app’s post shape', () => {
  it('shows each tag with the photo it is on, as the website does (reposted originals too)', () => {
    const photo = { id: id(401), storagePath: 'posts/a.jpg', mimeType: 'image/jpeg', altText: null, signedUrl: 'https://cdn.example/a.jpg', fileName: null }
    const tag = { mediaId: id(401), profileId: LEE, slug: 'officer-lee', fullName: 'Officer Lee', avatarUrl: 'https://cdn.example/lee.webp' }
    const post = toMobilePost(feedPost({ mediaItems: [photo], photoTags: [tag, { ...tag, profileId: ALI, slug: 'cadet-ali', fullName: 'Cadet Ali', avatarUrl: undefined }] }))
    expect(post.media[0]!.id).toBe(id(401))
    expect(post.photoTags).toEqual([tag, { mediaId: id(401), profileId: ALI, slug: 'cadet-ali', fullName: 'Cadet Ali', avatarUrl: null }])
    expect(toMobilePost(feedPost()).photoTags).toEqual([])
    const repost = toMobilePost(feedPost({ repostOf: { ...feedPost({ id: id(302), mediaItems: [photo], photoTags: [tag] }) } as never }))
    expect(repost.repostOf!.photoTags).toEqual([tag])
  })
})
