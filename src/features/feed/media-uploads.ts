import { createMediaUploadUrl } from '@/lib/aws/storage'
import { query as databaseQuery, withTransaction } from '@/lib/db/client'
import { createPendingPostMediaUpload, removeFeedImage } from './media'
import { POST_VIDEO_POSTER_MIME, isConvertibleVideoMime, isOwnedPostMediaStoragePath } from './media-policy'
import {
  abandonFeedVideoUpload,
  reserveFeedVideoConversion,
  type FeedVideoReservation,
  type FeedVideoReservationResult,
  type Query,
} from './video-conversions'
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

const productionQuery: Query = (text, values) => databaseQuery(text, values)

/** iPhone videos: the daily and monthly limits, checked and reserved before the upload is signed (video-conversions.ts). */
export type PostMediaUploadOptions = {
  reserveVideoConversion?: (reservation: FeedVideoReservation) => Promise<FeedVideoReservationResult>
}

const productionUploadOptions: Required<PostMediaUploadOptions> = {
  reserveVideoConversion: (reservation) => reserveFeedVideoConversion(
    (work) => withTransaction((client) => work(async (text, values) => (await client.query(text, values)).rows)),
    reservation,
  ),
}

/**
 * Signed uploads for a checked batch, all under one post id (a new one unless the batch continues one). An iPhone
 * video (only in a batch checked with conversion on) is signed only after its conversion is reserved: a member at 5
 * today, or a month at its 300 minutes, gets the words that say MP4 or WebM still works.
 */
export async function createPostMediaUploadsFor(profileId: string, batch: CheckedPostMediaUploadBatch, options: PostMediaUploadOptions = productionUploadOptions): Promise<PostMediaUploadsResult> {
  const postId = batch.postId ?? crypto.randomUUID()
  try {
    const uploads = await Promise.all(batch.files.map((file) => createPendingPostMediaUpload({
      profileId,
      postId,
      mimeType: file.mimeType,
      size: file.size,
    })))
    for (const [index, upload] of uploads.entries()) {
      if (!isConvertibleVideoMime(upload.mimeType)) continue
      const reserve = options.reserveVideoConversion ?? productionUploadOptions.reserveVideoConversion
      const reserved = await reserve({ profileId, postId, sourcePath: upload.storagePath, sourceBytes: upload.size, video: batch.files[index]?.video })
      if (!reserved.ok) {
        console.info('[feed_video_upload_refused]', { reason: reserved.reason })
        return { ok: false, error: reserved.error }
      }
    }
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
    // An iPhone video taken out before posting no longer counts against the member's day or the month.
    if (isConvertibleVideoMime(media.mimeType)) {
      await abandonFeedVideoUpload(productionQuery, { profileId, sourcePath: media.storagePath }).catch(() => undefined)
    }
    return { ok: true }
  } catch {
    return { ok: false, error: POST_MEDIA_DISCARD_FAILED }
  }
}
