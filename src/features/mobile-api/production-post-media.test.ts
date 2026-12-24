import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 6 (video and document posts): the upload routes work for the member behind the bearer token with no website
 * cookie session. The website's server actions for the same steps (features/feed/actions.ts) read that session, and
 * the poster backfill for administrators reads the cookie session's admin sign-in: both throw here, as they would for
 * an app request, and would be answered as 401 (the app signs out). The wiring reaches the website's upload steps
 * (features/feed/media-uploads.ts) with the member's id instead.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    requireAwsUser: noCookie(),
    canUsePlatformAdminAuthority: noCookie(),
    createMediaUploadUrl: vi.fn(async (input: { key: string }) => `https://bucket.example/${input.key}?X-Amz-Signature=u`),
    deleteMediaObject: vi.fn(async () => undefined),
    verifyPendingPostMedia: vi.fn(async () => undefined),
    assertPendingMediaDiscardable: vi.fn(async () => undefined),
    createStandardPost: vi.fn(async (_actor: string, post: { id?: string }) => post.id ?? 'new'),
    feedQueriesFor: vi.fn(),
    getPostById: vi.fn(async () => null),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError, requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/admin/mfa-gate', () => ({ canUsePlatformAdminAuthority: mocks.canUsePlatformAdminAuthority }))
vi.mock('@/lib/aws/storage', () => ({ createMediaUploadUrl: mocks.createMediaUploadUrl, deleteMediaObject: mocks.deleteMediaObject }))
vi.mock('@/features/feed/media', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/feed/media')>(),
  verifyPendingPostMedia: mocks.verifyPendingPostMedia,
}))
vi.mock('@/features/feed/service', () => ({
  assertPendingMediaDiscardableWithAurora: mocks.assertPendingMediaDiscardable,
  createStandardPostWithAurora: mocks.createStandardPost,
  createPollPostWithAurora: vi.fn(),
}))
vi.mock('@/features/feed/queries', () => ({ feedQueriesFor: mocks.feedQueriesFor }))
vi.mock('@/features/feed/automated-moderation-flag', () => ({ flagAutomatedModeration: vi.fn(async () => undefined) }))
vi.mock('@/features/moderation/automated', () => ({
  assessPlatformText: vi.fn(() => ({ decision: 'allow', category: null, reason: null, ruleIds: [] })),
  moderationBlockMessage: vi.fn(() => 'blocked'),
}))
vi.mock('./video-urls', () => ({ mobileVideoUrls: { videoUrl: () => null, posterUrls: async () => new Map() } }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const POST = '22222222-2222-4222-8222-222222222222'
const OBJECT = '33333333-3333-4333-8333-333333333333'
const VIDEO = `${USER.id}/${POST}/${OBJECT}.mp4`
const json = (path: string, body: unknown) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, body: JSON.stringify(body),
})

describe('production post media uploads (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.feedQueriesFor.mockImplementation(() => ({ getPostById: mocks.getPostById }))
  })

  async function api() {
    return (await import('./production-create-post')).mobileCreatePost
  }

  it('signs a video upload under the member’s own storage path', async () => {
    const response = await (await api()).uploads(USER, json('posts/uploads', { files: [{ mimeType: 'video/mp4', size: 5000 }] }))
    expect(response.status).toBe(200)
    const body = await response.json() as { postId: string; uploads: Array<{ storagePath: string }> }
    expect(body.uploads[0]!.storagePath).toMatch(new RegExp(`^${USER.id}/${body.postId}/[0-9a-f-]{36}\\.mp4$`))
    expect(mocks.createMediaUploadUrl).toHaveBeenCalledWith({ key: body.uploads[0]!.storagePath, contentType: 'video/mp4' })
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('signs a poster for the member’s own video without the cookie-bound administrator check', async () => {
    const response = await (await api()).posterUpload(USER, json('posts/uploads/poster', { videoStoragePath: VIDEO, size: 4000 }))
    expect(response.status).toBe(200)
    expect(mocks.createMediaUploadUrl).toHaveBeenCalledWith({ key: `${USER.id}/${POST}/${OBJECT}.poster.jpg`, contentType: 'image/jpeg', contentLength: 4000 })
    const other = await (await api()).posterUpload(USER, json('posts/uploads/poster', { videoStoragePath: VIDEO.replace(USER.id, '44444444-4444-4444-8444-444444444444'), size: 4000 }))
    expect(other.status).toBe(403)
    expect(mocks.canUsePlatformAdminAuthority).not.toHaveBeenCalled()
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('discards the member’s own pending upload with the website’s check', async () => {
    const response = await (await api()).discardUpload(USER, json('posts/uploads/discard', { postId: POST, storagePath: VIDEO, mimeType: 'video/mp4' }))
    expect(response.status).toBe(200)
    expect(mocks.assertPendingMediaDiscardable).toHaveBeenCalledWith(USER.id, VIDEO)
    expect(mocks.deleteMediaObject).toHaveBeenCalledWith(VIDEO)
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('publishes a video post after the website’s stored-file check, for the member', async () => {
    const media = { postId: POST, items: [{ storagePath: VIDEO, mimeType: 'video/mp4', size: 5000 }] }
    const response = await (await api()).createFromBody(USER, { category: 'achievement', body: 'Berthing', media })
    // Published; the read-back (mocked as not shown yet) says so without signing the member out.
    expect(response.status).toBe(404)
    expect(mocks.verifyPendingPostMedia).toHaveBeenCalledWith({ profileId: USER.id, postId: POST, storagePath: VIDEO, mimeType: 'video/mp4', size: 5000, pageCount: null })
    expect(mocks.createStandardPost).toHaveBeenCalledWith(USER.id, expect.objectContaining({ id: POST }))
    expect(mocks.feedQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })
})
