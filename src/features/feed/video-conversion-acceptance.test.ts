import { afterEach, describe, expect, it, vi } from 'vitest'
import { matchesFileSignature } from '@/lib/uploads/file-signature'
import {
  POST_CONVERTIBLE_VIDEO_MAX_BYTES,
  POST_CONVERTIBLE_VIDEO_TOO_LARGE_MESSAGE,
  POST_VIDEO_MAX_BYTES,
  POST_VIDEO_TOO_LONG_MESSAGE,
  buildPostMediaStoragePath,
  convertedVideoStoragePath,
  isOwnedPostMediaStoragePath,
  postMediaAcceptTypes,
  postMediaPickerHint,
  validatePostMediaMetadata,
} from './media-policy'
import { checkDiscardPendingPostMedia, checkPostMediaUploadBatch } from './media-upload-rules'
import { postMediaReferenceSchema } from './schemas'
import { FEED_VIDEO_CONVERSION_SWITCH, feedVideoConversionEnabled } from './video-conversion-switch'

/**
 * iPhone videos in the feed (owner-approved rules): MOV accepted only while the switch is on, up to 200 MB; MP4 and
 * WebM stay at 100 MB; every feed video up to 3 minutes. With the switch off everything is exactly as before.
 */
const MB = 1024 * 1024
const profileId = '11111111-1111-4111-8111-111111111111'
const postId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const objectId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const ON = { convertibleVideos: true }
const OFF = { convertibleVideos: false }

describe('the feed video conversion switch', () => {
  it('is off unless the task says exactly true', () => {
    expect(FEED_VIDEO_CONVERSION_SWITCH).toBe('FEED_VIDEO_CONVERSION_ENABLED')
    expect(feedVideoConversionEnabled({})).toBe(false)
    for (const value of ['', '1', 'yes', 'on', 'false', 'TRUEISH']) {
      expect(feedVideoConversionEnabled({ FEED_VIDEO_CONVERSION_ENABLED: value })).toBe(false)
    }
    expect(feedVideoConversionEnabled({ FEED_VIDEO_CONVERSION_ENABLED: 'true' })).toBe(true)
    expect(feedVideoConversionEnabled({ FEED_VIDEO_CONVERSION_ENABLED: ' TRUE ' })).toBe(true)
  })
})

describe('format and size acceptance', () => {
  it('switch off: an iPhone video is refused with exactly today’s words, MP4 and WebM keep 100 MB', () => {
    for (const options of [undefined, OFF]) {
      expect(validatePostMediaMetadata({ mimeType: 'video/quicktime', size: MB }, options)).toEqual({ ok: false, error: 'Choose a JPEG, PNG, WebP, MP4, WebM, or PDF file.' })
      expect(validatePostMediaMetadata({ mimeType: 'video/mp4', size: POST_VIDEO_MAX_BYTES }, options)).toEqual({ ok: true, mimeType: 'video/mp4', extension: 'mp4' })
      expect(validatePostMediaMetadata({ mimeType: 'video/webm', size: POST_VIDEO_MAX_BYTES + 1 }, options)).toEqual({ ok: false, error: 'Videos must be 100 MB or smaller.' })
    }
  })

  it('switch on: an iPhone video is accepted up to 200 MB and refused above it', () => {
    expect(POST_CONVERTIBLE_VIDEO_MAX_BYTES).toBe(200 * MB)
    expect(validatePostMediaMetadata({ mimeType: 'video/quicktime', size: 200 * MB }, ON)).toEqual({ ok: true, mimeType: 'video/quicktime', extension: 'mov' })
    expect(validatePostMediaMetadata({ mimeType: 'video/quicktime', size: 200 * MB + 1 }, ON)).toEqual({ ok: false, error: POST_CONVERTIBLE_VIDEO_TOO_LARGE_MESSAGE })
    expect(POST_CONVERTIBLE_VIDEO_TOO_LARGE_MESSAGE).toBe('iPhone (MOV) videos must be 200 MB or smaller. MP4 and WebM videos must be 100 MB or smaller.')
  })

  it('switch on: MP4 and WebM still stop at 100 MB, and unknown types name MOV too', () => {
    expect(validatePostMediaMetadata({ mimeType: 'video/mp4', size: 150 * MB }, ON)).toEqual({ ok: false, error: 'Videos must be 100 MB or smaller.' })
    expect(validatePostMediaMetadata({ mimeType: 'video/mp4', size: 100 * MB }, ON)).toEqual({ ok: true, mimeType: 'video/mp4', extension: 'mp4' })
    expect(validatePostMediaMetadata({ mimeType: 'video/x-matroska', size: MB }, ON)).toEqual({ ok: false, error: 'Choose a JPEG, PNG, WebP, MP4, WebM, MOV, or PDF file.' })
  })

  it('stores an iPhone video as <object>.mov and knows the MP4 it becomes', () => {
    const path = buildPostMediaStoragePath({ profileId, postId, mimeType: 'video/quicktime', objectId })
    expect(path).toBe(`${profileId}/${postId}/${objectId}.mov`)
    expect(isOwnedPostMediaStoragePath({ profileId, postId, storagePath: path, mimeType: 'video/quicktime' })).toBe(true)
    expect(isOwnedPostMediaStoragePath({ profileId, postId, storagePath: path, mimeType: 'video/mp4' })).toBe(false)
    expect(convertedVideoStoragePath(path)).toBe(`${profileId}/${postId}/${objectId}.mp4`)
    expect(convertedVideoStoragePath(`${profileId}/${postId}/${objectId}.mp4`)).toBeNull()
    expect(convertedVideoStoragePath(`learning/${postId}/${objectId}.mov`)).toBeNull()
    expect(convertedVideoStoragePath(`${profileId}/${postId}/x/${objectId}.mov`)).toBeNull()
  })

  it('recognises an iPhone video’s first bytes and refuses a renamed file', () => {
    const mov = new Uint8Array([0, 0, 0, 0x14, ...'ftypqt  '.split('').map((c) => c.charCodeAt(0))])
    expect(matchesFileSignature('video/quicktime', mov)).toBe(true)
    expect(matchesFileSignature('video/quicktime', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))).toBe(false)
  })
})

describe('upload batches (website and app)', () => {
  const mov = (extra: Record<string, unknown> = {}) => ({ files: [{ mimeType: 'video/quicktime', size: 150 * MB, fileName: 'IMG_0001.MOV', ...extra }] })

  it('switch off: refuses an iPhone video with today’s words and signs MP4 as before', () => {
    expect(checkPostMediaUploadBatch(mov())).toEqual({ ok: false, error: 'Choose a JPEG, PNG, WebP, MP4, WebM, or PDF file.' })
    expect(checkPostMediaUploadBatch({ files: [{ mimeType: 'video/mp4', size: 90 * MB, fileName: 'a.mp4' }] }))
      .toEqual({ ok: true, postId: undefined, files: [{ mimeType: 'video/mp4', size: 90 * MB }] })
  })

  it('switch on: accepts one iPhone video up to 3 minutes and keeps what the device read', () => {
    expect(checkPostMediaUploadBatch(mov({ durationSeconds: 180.4, width: 1080, height: 1920 }), ON)).toEqual({
      ok: true,
      postId: undefined,
      files: [{ mimeType: 'video/quicktime', size: 150 * MB, video: { durationSeconds: 180.4, width: 1080, height: 1920 } }],
    })
    // A device that could not read the length still uploads; the conversion is cut at 3 minutes either way.
    expect(checkPostMediaUploadBatch(mov(), ON)).toMatchObject({ ok: true, files: [{ video: { durationSeconds: null, width: null, height: null } }] })
  })

  it('switch on: refuses a video over 3 minutes, over 200 MB, or with photos', () => {
    expect(checkPostMediaUploadBatch(mov({ durationSeconds: 181 }), ON)).toEqual({ ok: false, error: POST_VIDEO_TOO_LONG_MESSAGE })
    expect(checkPostMediaUploadBatch({ files: [{ mimeType: 'video/quicktime', size: 200 * MB + 1, fileName: 'a.mov' }] }, ON))
      .toEqual({ ok: false, error: POST_CONVERTIBLE_VIDEO_TOO_LARGE_MESSAGE })
    expect(checkPostMediaUploadBatch({ files: [{ mimeType: 'video/quicktime', size: MB, fileName: 'a.mov' }, { mimeType: 'image/jpeg', size: 1, fileName: 'b.jpg' }] }, ON))
      .toEqual({ ok: false, error: 'Choose up to 10 photos, or attach one video or one PDF document.' })
  })

  it('lets a member discard an iPhone upload only while the switch is on', () => {
    const discard = { postId, storagePath: `${profileId}/${postId}/${objectId}.mov`, mimeType: 'video/quicktime' }
    expect(checkDiscardPendingPostMedia(discard)).toEqual({ ok: false, error: 'Invalid media.' })
    expect(checkDiscardPendingPostMedia(discard, ON)).toEqual({ ok: true, ...discard })
  })
})

describe('the composer’s words and picker', () => {
  it('switch off: today’s hint and types; switch on: names MOV, both limits and the 3 minutes', () => {
    expect(postMediaPickerHint()).toBe('Up to 10 photos · MP4 or WebM video, up to 100 MB')
    expect(postMediaAcceptTypes()).toBe('image/jpeg,image/png,image/webp,video/mp4,video/webm')
    expect(postMediaPickerHint(ON)).toBe('Up to 10 photos · MP4 or WebM video up to 100 MB · iPhone (MOV) video up to 200 MB · videos up to 3 minutes')
    expect(postMediaAcceptTypes(ON)).toBe('image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.mov')
  })
})

describe('the post’s media reference (website and app)', () => {
  afterEach(() => vi.unstubAllEnvs())
  const reference = {
    postId,
    storagePath: `${profileId}/${postId}/${objectId}.mov`,
    mimeType: 'video/quicktime',
    size: 150 * MB,
    position: 0,
    fileName: 'IMG_0001.MOV',
  }

  it('refuses an iPhone video while the switch is off and accepts it while it is on', () => {
    expect(postMediaReferenceSchema.safeParse(reference).success).toBe(false)
    vi.stubEnv('FEED_VIDEO_CONVERSION_ENABLED', 'true')
    expect(postMediaReferenceSchema.safeParse(reference).success).toBe(true)
  })
})
