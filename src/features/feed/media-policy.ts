export const POST_IMAGE_MAX_BYTES = 5 * 1024 * 1024
export const POST_IMAGE_MAX_COUNT = 10
/** Round P3: feed videos are served as uploaded (no transcoding), so they are capped by size and length. */
export const POST_VIDEO_MAX_BYTES = 100 * 1024 * 1024
export const POST_VIDEO_MAX_SECONDS = 3 * 60
/** Videos taller and wider than 720p upload and play slower; the composer suggests recording at 720p. */
export const POST_VIDEO_SUGGESTED_MAX_LINES = 720
export const POST_DOCUMENT_MAX_BYTES = 25 * 1024 * 1024
export const POST_DOCUMENT_MAX_PAGES = 50

export const POST_MEDIA_MIME_EXTENSION = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'application/pdf': 'pdf',
} as const

export type PostMediaMime = keyof typeof POST_MEDIA_MIME_EXTENSION

/**
 * iPhone videos (owner-approved, Dec 2026): QuickTime `.mov` files, usually HEVC and often HDR or Dolby Vision, which
 * many browsers cannot play. They are accepted only while feed video conversion is switched on
 * (FEED_VIDEO_CONVERSION_ENABLED, ./video-conversion-switch.ts), up to 200 MB, and are converted to an H.264 MP4 before
 * the post shows the video. MP4 and WebM keep their 100 MB limit, and every feed video its 3-minute limit.
 */
export const POST_CONVERTIBLE_VIDEO_MIME = 'video/quicktime'
export const POST_CONVERTIBLE_VIDEO_EXTENSION = 'mov'
export const POST_CONVERTIBLE_VIDEO_MAX_BYTES = 200 * 1024 * 1024
export type PostConvertibleVideoMime = typeof POST_CONVERTIBLE_VIDEO_MIME
/** What a member may upload: the media a post stores, plus an iPhone video while conversion is on. */
export type PostUploadMime = PostMediaMime | PostConvertibleVideoMime

/** `convertibleVideos`: feed video conversion is switched on (off by default; see ./video-conversion-switch.ts). */
export type PostMediaPolicyOptions = { convertibleVideos?: boolean }

export const POST_CONVERTIBLE_VIDEO_TOO_LARGE_MESSAGE = 'iPhone (MOV) videos must be 200 MB or smaller. MP4 and WebM videos must be 100 MB or smaller.'

export type PostMediaMetadataValidation =
  | { ok: true; mimeType: PostUploadMime; extension: string }
  | { ok: false; error: string }

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function isVideoPostMediaMime(value: string): value is 'video/mp4' | 'video/webm' {
  return value === 'video/mp4' || value === 'video/webm'
}

export function isConvertibleVideoMime(value: string): value is PostConvertibleVideoMime {
  return value === POST_CONVERTIBLE_VIDEO_MIME
}

function isPostMediaMime(value: string): value is PostMediaMime {
  return Object.prototype.hasOwnProperty.call(POST_MEDIA_MIME_EXTENSION, value)
}

/** The file extension an upload of this type is stored with. */
export function postUploadExtension(mimeType: PostUploadMime): string {
  return isConvertibleVideoMime(mimeType) ? POST_CONVERTIBLE_VIDEO_EXTENSION : POST_MEDIA_MIME_EXTENSION[mimeType]
}

export function validatePostMediaMetadata(input: {
  mimeType: string
  size: number
}, options: PostMediaPolicyOptions = {}): PostMediaMetadataValidation {
  if (!Number.isFinite(input.size) || !Number.isInteger(input.size) || input.size <= 0) {
    return { ok: false, error: 'Media file size is invalid.' }
  }

  if (options.convertibleVideos && isConvertibleVideoMime(input.mimeType)) {
    if (input.size > POST_CONVERTIBLE_VIDEO_MAX_BYTES) return { ok: false, error: POST_CONVERTIBLE_VIDEO_TOO_LARGE_MESSAGE }
    return { ok: true, mimeType: input.mimeType, extension: POST_CONVERTIBLE_VIDEO_EXTENSION }
  }

  if (!isPostMediaMime(input.mimeType)) {
    return {
      ok: false,
      error: options.convertibleVideos ? 'Choose a JPEG, PNG, WebP, MP4, WebM, MOV, or PDF file.' : 'Choose a JPEG, PNG, WebP, MP4, WebM, or PDF file.',
    }
  }

  if (input.mimeType === 'application/pdf') {
    if (input.size > POST_DOCUMENT_MAX_BYTES) {
      return { ok: false, error: 'PDF documents must be 25 MB or smaller.' }
    }
  } else if (isVideoPostMediaMime(input.mimeType)) {
    if (input.size > POST_VIDEO_MAX_BYTES) {
      return { ok: false, error: 'Videos must be 100 MB or smaller.' }
    }
  } else if (input.size > POST_IMAGE_MAX_BYTES) {
    return { ok: false, error: 'Images must be 5 MiB or smaller.' }
  }

  return {
    ok: true,
    mimeType: input.mimeType,
    extension: POST_MEDIA_MIME_EXTENSION[input.mimeType],
  }
}

export const POST_VIDEO_TOO_LONG_MESSAGE = 'Videos can be up to 3 minutes long. Trim this one and try again.'
export const POST_VIDEO_720P_HINT = 'Tip: this video is larger than 720p. Recording at 720p makes it upload and play faster.'

/**
 * Round P3: what the browser read from a picked video (duration and frame size). Too long is refused;
 * above 720p is allowed with a hint. Unreadable details (null) leave the size cap as the only check.
 */
export function validatePostVideoDetails(details: { durationSeconds: number; width: number; height: number } | null):
  | { ok: true; hint: string | null }
  | { ok: false; error: string } {
  if (!details) return { ok: true, hint: null }
  if (Number.isFinite(details.durationSeconds) && details.durationSeconds > POST_VIDEO_MAX_SECONDS + 0.5) {
    return { ok: false, error: POST_VIDEO_TOO_LONG_MESSAGE }
  }
  const shortSide = Math.min(details.width, details.height)
  return { ok: true, hint: shortSide > POST_VIDEO_SUGGESTED_MAX_LINES ? POST_VIDEO_720P_HINT : null }
}

export function buildPostMediaStoragePath(input: {
  profileId: string
  postId: string
  mimeType: PostUploadMime
  objectId?: string
}): string {
  const objectId = input.objectId ?? crypto.randomUUID()
  return `${input.profileId}/${input.postId}/${objectId}.${postUploadExtension(input.mimeType)}`
}

export function isOwnedPostMediaStoragePath(input: {
  profileId: string
  postId: string
  storagePath: string
  mimeType: PostUploadMime
}): boolean {
  const parts = input.storagePath.split('/')
  if (parts.length !== 3 || parts[0] !== input.profileId || parts[1] !== input.postId) return false

  const filename = parts[2] ?? ''
  const extension = postUploadExtension(input.mimeType)
  const suffix = `.${extension}`
  if (!filename.endsWith(suffix)) return false

  const objectId = filename.slice(0, -suffix.length)
  return UUID_PATTERN.test(objectId)
}

/**
 * Round H (H1): a video's poster is a JPEG frame captured in the browser and stored next to the
 * video as `<videoObjectId>.poster.jpg`. The name is derived from the video's, so no database
 * column is needed: the player always asks for it, and a video without one simply has no poster.
 */
export const POST_VIDEO_POSTER_MAX_BYTES = 512 * 1024
export const POST_VIDEO_POSTER_MIME = 'image/jpeg'
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm'])

export function parsePostVideoStoragePath(storagePath: string): { profileId: string; postId: string; objectId: string } | null {
  const parts = storagePath.split('/')
  if (parts.length !== 3) return null
  const [profileId, postId, filename] = parts
  const match = (filename ?? '').match(/^([0-9a-f-]+)\.([a-z0-9]+)$/i)
  if (!profileId || !postId || !match) return null
  const [, objectId, extension] = match
  if (!objectId || !extension || !VIDEO_EXTENSIONS.has(extension.toLowerCase())) return null
  if (![profileId, postId, objectId].every((value) => UUID_PATTERN.test(value))) return null
  return { profileId, postId, objectId }
}

export function postVideoPosterStoragePath(videoStoragePath: string): string | null {
  const video = parsePostVideoStoragePath(videoStoragePath)
  return video ? `${video.profileId}/${video.postId}/${video.objectId}.poster.jpg` : null
}

/**
 * The MP4 an iPhone video becomes: the same folder and object id with `.mp4`, so the post stores this path from the
 * start and the poster (`<objectId>.poster.jpg`) is shared by both. Null for anything but an owned-shape `.mov` path.
 */
export function convertedVideoStoragePath(sourcePath: string): string | null {
  const parts = sourcePath.split('/')
  if (parts.length !== 3) return null
  const [profileId, postId, filename] = parts
  const match = (filename ?? '').match(/^([0-9a-f-]+)\.mov$/i)
  if (!profileId || !postId || !match?.[1]) return null
  if (![profileId, postId, match[1]].every((value) => UUID_PATTERN.test(value))) return null
  return `${profileId}/${postId}/${match[1]}.mp4`
}

/** The composer's "Photo / Video" hint (the app reads the same words from GET /api/mobile/v1/config). */
export function postMediaPickerHint(options: PostMediaPolicyOptions = {}): string {
  return options.convertibleVideos
    ? 'Up to 10 photos · MP4 or WebM video up to 100 MB · iPhone (MOV) video up to 200 MB · videos up to 3 minutes'
    : 'Up to 10 photos · MP4 or WebM video, up to 100 MB'
}

/** The composer's file picker types. */
export function postMediaAcceptTypes(options: PostMediaPolicyOptions = {}): string {
  const base = 'image/jpeg,image/png,image/webp,video/mp4,video/webm'
  return options.convertibleVideos ? `${base},video/quicktime,.mov` : base
}

/**
 * iPhone videos: a post's video that is still being converted, or whose conversion failed. The feed's media URL for it
 * carries the state (`?conversion=preparing|failed`), so every place that already gets the post's media URLs (feed,
 * profile, post page, notifications, the app) gets the state with it.
 */
export type FeedVideoConversionState = 'preparing' | 'failed'
export const FEED_VIDEO_CONVERSION_PARAM = 'conversion'

export function withFeedVideoConversion(url: string, state: FeedVideoConversionState): string {
  return `${url}${url.includes('?') ? '&' : '?'}${FEED_VIDEO_CONVERSION_PARAM}=${state}`
}

export function feedVideoConversionFromUrl(url: string | null | undefined): FeedVideoConversionState | null {
  const match = url?.match(/[?&]conversion=(preparing|failed)(?:&|$)/)
  return match ? match[1] as FeedVideoConversionState : null
}

export const FEED_VIDEO_PREPARING_MESSAGE = 'This video is being prepared. It usually takes a few minutes.'
export const FEED_VIDEO_FAILED_AUTHOR_MESSAGE = 'This video couldn’t be prepared. Delete this post and post the video again, or post it as an MP4 or WebM video of up to 100 MB.'
export const FEED_VIDEO_FAILED_VIEWER_MESSAGE = 'This video isn’t available.'

/** The in-app notice (type 'feed_video_failed') to the member whose iPhone video could not be prepared. */
export const FEED_VIDEO_FAILED_NOTIFICATION_MESSAGE = 'Your video couldn’t be prepared. Open the post to post it again.'
