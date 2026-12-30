import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The upload steps for an iPhone video (switch on) and the unchanged ones with the switch off. */
const storage = vi.hoisted(() => ({
  createMediaUploadUrl: vi.fn(async () => 'https://s3.example/upload'),
  headMediaObject: vi.fn(async () => ({ contentType: 'video/quicktime' as string | null, contentLength: 150 * 1024 * 1024 as number | null })),
  getMediaObject: vi.fn(),
  putMediaObject: vi.fn(),
  deleteMediaObject: vi.fn(),
}))
const signature = vi.hoisted(() => ({ verifyStoredUploadSignature: vi.fn(async () => 'match' as const) }))
const cdn = vi.hoisted(() => ({ prepareMediaForCdn: vi.fn(async () => undefined) }))
vi.mock('@/lib/aws/storage', () => storage)
vi.mock('@/lib/uploads/verify-stored-upload', () => signature)
vi.mock('@/lib/media-cdn/prepare-media', () => cdn)
const database = vi.hoisted(() => ({ query: vi.fn(async () => [] as Array<Record<string, unknown>>) }))
vi.mock('@/lib/db/client', () => database)

import { createPendingPostMediaUpload, resolveFeedMediaUrls, verifyPendingPostMedia } from './media'

const MB = 1024 * 1024
const profileId = '11111111-1111-4111-8111-111111111111'
const postId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const objectId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const movPath = `${profileId}/${postId}/${objectId}.mov`

describe('iPhone video uploads', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => vi.unstubAllEnvs())

  it('switch off: signs and accepts nothing but today’s types', async () => {
    await expect(createPendingPostMediaUpload({ profileId, postId, mimeType: 'video/quicktime', size: MB })).rejects.toThrow('feed_media_policy_invalid')
    await expect(verifyPendingPostMedia({ profileId, postId, storagePath: movPath, mimeType: 'video/quicktime', size: 150 * MB })).rejects.toThrow('feed_media_policy_invalid')
    expect(storage.createMediaUploadUrl).not.toHaveBeenCalled()
    expect(storage.headMediaObject).not.toHaveBeenCalled()
  })

  it('switch on: signs a QuickTime upload under <object>.mov', async () => {
    vi.stubEnv('FEED_VIDEO_CONVERSION_ENABLED', 'true')
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(objectId)
    const upload = await createPendingPostMediaUpload({ profileId, postId, mimeType: 'video/quicktime', size: 150 * MB })
    expect(upload).toMatchObject({ postId, storagePath: movPath, mimeType: 'video/quicktime', size: 150 * MB })
    expect(storage.createMediaUploadUrl).toHaveBeenCalledWith({ key: movPath, contentType: 'video/quicktime' })
  })

  it('switch on: checks the stored bytes are QuickTime and never copies the original to the CDN', async () => {
    vi.stubEnv('FEED_VIDEO_CONVERSION_ENABLED', 'true')
    await verifyPendingPostMedia({ profileId, postId, storagePath: movPath, mimeType: 'video/quicktime', size: 150 * MB })
    expect(signature.verifyStoredUploadSignature).toHaveBeenCalledWith(movPath, 'video/quicktime', 150 * MB)
    expect(cdn.prepareMediaForCdn).not.toHaveBeenCalled()
  })

  it('switch on: a renamed file or a different size is refused', async () => {
    vi.stubEnv('FEED_VIDEO_CONVERSION_ENABLED', 'true')
    signature.verifyStoredUploadSignature.mockResolvedValueOnce('mismatch' as never)
    await expect(verifyPendingPostMedia({ profileId, postId, storagePath: movPath, mimeType: 'video/quicktime', size: 150 * MB })).rejects.toThrow('feed_media_metadata_mismatch')
    await expect(verifyPendingPostMedia({ profileId, postId, storagePath: movPath, mimeType: 'video/quicktime', size: 149 * MB })).rejects.toThrow('feed_media_metadata_mismatch')
  })

  it('MP4 videos still get their CDN copy, switch on or off', async () => {
    const mp4Path = `${profileId}/${postId}/${objectId}.mp4`
    storage.headMediaObject.mockResolvedValue({ contentType: 'video/mp4', contentLength: 90 * MB })
    await verifyPendingPostMedia({ profileId, postId, storagePath: mp4Path, mimeType: 'video/mp4', size: 90 * MB })
    vi.stubEnv('FEED_VIDEO_CONVERSION_ENABLED', 'true')
    await verifyPendingPostMedia({ profileId, postId, storagePath: mp4Path, mimeType: 'video/mp4', size: 90 * MB })
    expect(cdn.prepareMediaForCdn).toHaveBeenCalledTimes(2)
    expect(cdn.prepareMediaForCdn).toHaveBeenCalledWith({ key: mp4Path, contentType: 'video/mp4' })
  })
})

describe('the feed’s media URLs for converting iPhone videos', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => vi.unstubAllEnvs())
  const mp4Path = `${profileId}/${postId}/${objectId}.mp4`

  it('switch off: reads nothing more and returns today’s URLs', async () => {
    const urls = await resolveFeedMediaUrls([mp4Path])
    expect(database.query).not.toHaveBeenCalled()
    expect(urls.get(mp4Path)).not.toContain('conversion=')
  })

  it('switch on: adds the state of a video still converting or failed, and nothing to a ready one', async () => {
    vi.stubEnv('FEED_VIDEO_CONVERSION_ENABLED', 'true')
    database.query.mockResolvedValueOnce([{ output_path: mp4Path, status: 'processing' }])
    const urls = await resolveFeedMediaUrls([mp4Path, `${profileId}/${postId}/other.mp4`])
    expect(database.query).toHaveBeenCalledTimes(1)
    expect(urls.get(mp4Path)).toMatch(/[?&]conversion=preparing$/)
    expect(urls.get(`${profileId}/${postId}/other.mp4`)).not.toContain('conversion=')
  })
})
