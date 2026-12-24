import { z } from 'zod'
import {
  POST_DOCUMENT_MAX_PAGES,
  POST_IMAGE_MAX_COUNT,
  POST_VIDEO_POSTER_MAX_BYTES,
  parsePostVideoStoragePath,
  postVideoPosterStoragePath,
  validatePostMediaMetadata,
  type PostMediaMime,
} from './media-policy'

/**
 * The website's checks on a post media upload request (moved unchanged from the server actions in
 * features/feed/actions.ts), run before the member is looked up. Pure: no storage or database. The steps that sign
 * and remove uploads for a member are in ./media-uploads.ts.
 */

export const POST_MEDIA_PREPARE_FAILED = 'We could not prepare your media upload. Please try again.'
export const POST_VIDEO_POSTER_INVALID = 'Invalid poster.'
export const POST_VIDEO_POSTER_PREPARE_FAILED = 'We could not prepare the poster upload.'
export const POST_MEDIA_INVALID = 'Invalid media.'
export const POST_MEDIA_DISCARD_FAILED = 'We could not remove this media.'

const postMediaUploadBatchSchema = z.object({
  postId: z.string().uuid().optional(),
  files: z.array(z.object({
    mimeType: z.string().min(1).max(100),
    size: z.number().int().positive(),
    fileName: z.string().trim().min(1).max(255),
    pageCount: z.number().int().min(1).max(POST_DOCUMENT_MAX_PAGES).nullable().optional(),
  })).min(1).max(POST_IMAGE_MAX_COUNT),
})

export type CheckedPostMediaUploadBatch = {
  ok: true
  postId: string | undefined
  files: Array<{ mimeType: PostMediaMime; size: number }>
}

/**
 * The website's rules for one upload batch, checked before the member is looked up: up to 10 photos (JPEG, PNG, WebP,
 * 5 MiB each), or one video (MP4 or WebM, 100 MB), or one PDF (25 MB, 1–50 pages, the page count read on the device).
 */
export function checkPostMediaUploadBatch(input: unknown): CheckedPostMediaUploadBatch | { ok: false; error: string } {
  const parsed = postMediaUploadBatchSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: `Choose up to ${POST_IMAGE_MAX_COUNT} supported media files.` }

  const validated = parsed.data.files.map((file) => ({
    file,
    metadata: validatePostMediaMetadata({ mimeType: file.mimeType, size: file.size }),
  }))
  const files: CheckedPostMediaUploadBatch['files'] = []
  for (const { file, metadata } of validated) {
    if (!metadata.ok) return { ok: false, error: metadata.error }
    files.push({ mimeType: metadata.mimeType, size: file.size })
  }

  if (parsed.data.files.length > 1 && parsed.data.files.some((file) => !file.mimeType.startsWith('image/'))) {
    return { ok: false, error: `Choose up to ${POST_IMAGE_MAX_COUNT} photos, or attach one video or one PDF document.` }
  }

  const pdf = parsed.data.files.find((file) => file.mimeType === 'application/pdf')
  if (pdf && (pdf.pageCount == null || pdf.pageCount < 1 || pdf.pageCount > POST_DOCUMENT_MAX_PAGES)) {
    return { ok: false, error: `PDF documents can have no more than ${POST_DOCUMENT_MAX_PAGES} pages.` }
  }

  return { ok: true, postId: parsed.data.postId, files }
}

const postVideoPosterUploadSchema = z.object({
  videoStoragePath: z.string().min(1).max(500),
  size: z.number().int().positive().max(POST_VIDEO_POSTER_MAX_BYTES),
})

export type CheckedPostVideoPosterUpload = {
  ok: true
  videoStoragePath: string
  size: number
  videoProfileId: string
  posterPath: string
}

/** A poster is a JPEG of up to 512 KB, stored next to a video as `<video>.poster.jpg`. */
export function checkPostVideoPosterUpload(input: unknown): CheckedPostVideoPosterUpload | { ok: false; error: string } {
  const parsed = postVideoPosterUploadSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: POST_VIDEO_POSTER_INVALID }
  const video = parsePostVideoStoragePath(parsed.data.videoStoragePath)
  const posterPath = postVideoPosterStoragePath(parsed.data.videoStoragePath)
  if (!video || !posterPath) return { ok: false, error: POST_VIDEO_POSTER_INVALID }
  return { ok: true, videoStoragePath: parsed.data.videoStoragePath, size: parsed.data.size, videoProfileId: video.profileId, posterPath }
}

const discardPendingPostMediaSchema = z.object({
  postId: z.string().uuid(),
  storagePath: z.string().min(1).max(500),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'application/pdf']),
})

export type CheckedDiscardPendingPostMedia = { ok: true } & z.infer<typeof discardPendingPostMediaSchema>

export function checkDiscardPendingPostMedia(input: unknown): CheckedDiscardPendingPostMedia | { ok: false; error: string } {
  const parsed = discardPendingPostMediaSchema.safeParse(input)
  return parsed.success ? { ok: true, ...parsed.data } : { ok: false, error: POST_MEDIA_INVALID }
}
