import { randomUUID } from 'node:crypto'
import { createMediaUploadUrl, headMediaObject } from '@/lib/aws/storage'
import { createMediaImageSrc } from '@/lib/images/media-image-src'
import { prepareMediaForCdn } from '@/lib/media-cdn/prepare-media'
import { verifyStoredUploadSignature } from '@/lib/uploads/verify-stored-upload'
import { GUIDE_COVER_MAX_BYTES, GUIDE_COVER_MIME_TYPES, guideCoverMime, isGuideCoverPath, type GuideCoverMime } from './guide-policy'

/**
 * SEO round 1 (8): guide covers live under site/guides/ in the media bucket (public-facing site images, 30-day CDN
 * links like the About page's). Uploaded straight from the admin's browser with a presigned URL, then checked on save:
 * the stored object must be the image type its name says, within the size limit, with real image bytes.
 */
export async function prepareGuideCoverUpload(input: { contentType: string; size: number }) {
  const mime = (Object.keys(GUIDE_COVER_MIME_TYPES) as GuideCoverMime[]).find((value) => value === input.contentType)
  if (!mime || !Number.isInteger(input.size) || input.size <= 0 || input.size > GUIDE_COVER_MAX_BYTES) return null
  const path = `site/guides/${randomUUID()}.${GUIDE_COVER_MIME_TYPES[mime]}`
  const uploadUrl = await createMediaUploadUrl({ key: path, contentType: mime, contentLength: input.size })
  return { path, uploadUrl }
}

export async function verifyGuideCover(path: string): Promise<boolean> {
  const mime = isGuideCoverPath(path) ? guideCoverMime(path) : null
  if (!mime) return false
  try {
    const stored = await headMediaObject(path)
    if (stored.contentType !== mime || !stored.contentLength || stored.contentLength > GUIDE_COVER_MAX_BYTES) return false
    if (await verifyStoredUploadSignature(path, mime, stored.contentLength) !== 'match') return false
    await prepareMediaForCdn({ key: path, contentType: mime, skipIfPresent: true })
    return true
  } catch {
    return false
  }
}

/** Image address for a stored cover, or null when there is none or it cannot be signed. */
export async function guideCoverSrc(path: string | null): Promise<string | null> {
  if (!path || !isGuideCoverPath(path)) return null
  try {
    return await createMediaImageSrc(path)
  } catch {
    return null
  }
}
