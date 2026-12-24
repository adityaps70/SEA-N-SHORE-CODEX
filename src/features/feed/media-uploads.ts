import { createMediaUploadUrl } from '@/lib/aws/storage'
import { createPendingPostMediaUpload, removeFeedImage } from './media'
import { POST_VIDEO_POSTER_MIME, isOwnedPostMediaStoragePath } from './media-policy'
import {
  POST_MEDIA_DISCARD_FAILED,
  POST_MEDIA_INVALID,
  POST_MEDIA_PREPARE_FAILED,
  POST_VIDEO_POSTER_INVALID,
  POST_VIDEO_POSTER_PREPARE_FAILED,
  type CheckedDiscardPendingPostMedia,
  type CheckedPostMediaUploadBatch,
  type CheckedPostVideoPosterUpload,
} from './media-upload-rules'
import { assertPendingMediaDiscardableWithAurora } from './service'

/**
 * The website's post media upload steps (signed uploads for a new post's photos, video or PDF, a video's poster frame,
 * and discarding an upload the member removed before posting), for a member already known by id, after the checks in
 * ./media-upload-rules.ts. The website's server actions (features/feed/actions.ts) find the member from the cookie
 * session and call these; the mobile API (features/mobile-api) calls them for the member behind the bearer token.
 * Moved here unchanged from actions.ts.
 */

export type PendingPostMediaUpload = Awaited<ReturnType<typeof createPendingPostMediaUpload>>
export type PostMediaUploadsResult = { ok: true; uploads: PendingPostMediaUpload[] } | { ok: false; error: string }
export type PostVideoPosterUploadResult = { ok: true; uploadUrl: string; posterPath: string } | { ok: false; error: string }
export type DiscardPendingPostMediaResult = { ok: true } | { ok: false; error: string }

function safeErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  return /^[a-z][a-z0-9_]{0,79}$/.test(message) ? message : 'unknown_error'
}

/** Signed uploads for a checked batch, all under one post id (a new one unless the batch continues one). */
export async function createPostMediaUploadsFor(profileId: string, batch: CheckedPostMediaUploadBatch): Promise<PostMediaUploadsResult> {
  const postId = batch.postId ?? crypto.randomUUID()
  try {
    const uploads = await Promise.all(batch.files.map((file) => createPendingPostMediaUpload({
      profileId,
      postId,
      mimeType: file.mimeType,
      size: file.size,
    })))
    return { ok: true, uploads }
  } catch (error) {
    console.error('[feed_media_presign_failed]', { errorCode: safeErrorCode(error) })
    return { ok: false, error: POST_MEDIA_PREPARE_FAILED }
  }
}

/**
 * Round H (H1): a signed, size-bound PUT for a video's poster frame. The video's author may add one while composing
 * or later; `adminMayAdd` is the website's platform-administrator backfill for a posted video that has none (it reads
 * the cookie session's admin sign-in, so the mobile API leaves it out). Nothing is written to the database.
 */
export async function createPostVideoPosterUploadFor(
  profileId: string,
  poster: CheckedPostVideoPosterUpload,
  options: { adminMayAdd?: (profileId: string, videoStoragePath: string) => Promise<boolean> } = {},
): Promise<PostVideoPosterUploadResult> {
  try {
    const allowed = poster.videoProfileId === profileId
      || (options.adminMayAdd ? await options.adminMayAdd(profileId, poster.videoStoragePath) : false)
    if (!allowed) return { ok: false, error: POST_VIDEO_POSTER_INVALID }
    const uploadUrl = await createMediaUploadUrl({ key: poster.posterPath, contentType: POST_VIDEO_POSTER_MIME, contentLength: poster.size })
    return { ok: true, uploadUrl, posterPath: poster.posterPath }
  } catch (error) {
    console.error('[feed_video_poster_presign_failed]', { errorCode: safeErrorCode(error) })
    return { ok: false, error: POST_VIDEO_POSTER_PREPARE_FAILED }
  }
}

/** Removes the member's own upload that is not part of a published post (the composer's "remove" before posting). */
export async function discardPendingPostMediaFor(profileId: string, media: CheckedDiscardPendingPostMedia): Promise<DiscardPendingPostMediaResult> {
  if (!isOwnedPostMediaStoragePath({ profileId, postId: media.postId, storagePath: media.storagePath, mimeType: media.mimeType })) {
    return { ok: false, error: POST_MEDIA_INVALID }
  }
  try {
    await assertPendingMediaDiscardableWithAurora(profileId, media.storagePath)
    await removeFeedImage(media.storagePath)
    return { ok: true }
  } catch {
    return { ok: false, error: POST_MEDIA_DISCARD_FAILED }
  }
}
