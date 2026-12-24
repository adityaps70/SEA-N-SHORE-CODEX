import { describe, expect, it } from 'vitest'
import {
  checkDiscardPendingPostMedia,
  checkPostMediaUploadBatch,
  checkPostVideoPosterUpload,
} from './media-upload-rules'

const MB = 1024 * 1024
const PROFILE = '11111111-1111-4111-8111-111111111111'
const POST = '22222222-2222-4222-8222-222222222222'
const OBJECT = '33333333-3333-4333-8333-333333333333'
const file = (mimeType: string, size: number, extra: Record<string, unknown> = {}) => ({ mimeType, size, fileName: 'media', ...extra })

describe('post media upload rules (moved from the website’s server actions)', () => {
  it('accepts up to 10 photos, one video, or one PDF with its page count', () => {
    expect(checkPostMediaUploadBatch({ files: Array.from({ length: 10 }, () => file('image/png', MB)) })).toMatchObject({ ok: true, postId: undefined })
    expect(checkPostMediaUploadBatch({ postId: POST, files: [file('video/webm', 100 * MB)] })).toEqual({ ok: true, postId: POST, files: [{ mimeType: 'video/webm', size: 100 * MB }] })
    expect(checkPostMediaUploadBatch({ files: [file('application/pdf', 25 * MB, { pageCount: 50 })] }).ok).toBe(true)
  })

  it('refuses with the website’s words', () => {
    const error = (input: unknown) => {
      const result = checkPostMediaUploadBatch(input)
      return result.ok ? null : result.error
    }
    expect(error({ files: [] })).toBe('Choose up to 10 supported media files.')
    expect(error({ files: Array.from({ length: 11 }, () => file('image/png', 1)) })).toBe('Choose up to 10 supported media files.')
    expect(error({ files: [file('image/png', 1, { fileName: '' })] })).toBe('Choose up to 10 supported media files.')
    expect(error({ files: [file('application/zip', 1)] })).toBe('Choose a JPEG, PNG, WebP, MP4, WebM, or PDF file.')
    expect(error({ files: [file('video/mp4', 100 * MB + 1)] })).toBe('Videos must be 100 MB or smaller.')
    expect(error({ files: [file('image/png', 1), file('application/pdf', 1, { pageCount: 1 })] })).toBe('Choose up to 10 photos, or attach one video or one PDF document.')
    expect(error({ files: [file('application/pdf', 1)] })).toBe('PDF documents can have no more than 50 pages.')
  })

  it('checks a poster against its video’s storage path and the 512 KB cap', () => {
    const video = `${PROFILE}/${POST}/${OBJECT}.mp4`
    expect(checkPostVideoPosterUpload({ videoStoragePath: video, size: 512 * 1024 })).toEqual({
      ok: true, videoStoragePath: video, size: 512 * 1024, videoProfileId: PROFILE, posterPath: `${PROFILE}/${POST}/${OBJECT}.poster.jpg`,
    })
    expect(checkPostVideoPosterUpload({ videoStoragePath: video, size: 512 * 1024 + 1 })).toEqual({ ok: false, error: 'Invalid poster.' })
    expect(checkPostVideoPosterUpload({ videoStoragePath: video.replace('.mp4', '.pdf'), size: 1 })).toEqual({ ok: false, error: 'Invalid poster.' })
  })

  it('checks a discard request’s shape', () => {
    expect(checkDiscardPendingPostMedia({ postId: POST, storagePath: 'x', mimeType: 'video/mp4' })).toEqual({ ok: true, postId: POST, storagePath: 'x', mimeType: 'video/mp4' })
    expect(checkDiscardPendingPostMedia({ postId: 'nope', storagePath: 'x', mimeType: 'video/mp4' })).toEqual({ ok: false, error: 'Invalid media.' })
  })
})
