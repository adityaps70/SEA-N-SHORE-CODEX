import { postVideoPosterStoragePath, POST_VIDEO_POSTER_MIME } from '@/features/feed/media-policy'
import { createMediaDownloadUrl, mediaObjectExists } from '@/lib/aws/storage'
import { cdnFileUrl } from '@/lib/media-cdn/media-cdn'
import type { MobileVideoUrls } from './feed'

/**
 * A video's poster as the website's player gets it (app/api/feed-media: `<video>.poster.jpg`, checked to exist, then
 * an hour-stable signed storage URL; posters are not copied to the media CDN). Null when there is none, or when it
 * cannot be checked: a missing poster never stops the post from showing.
 */
export async function videoPosterUrl(videoStoragePath: string): Promise<string | null> {
  const key = postVideoPosterStoragePath(videoStoragePath)
  if (!key) return null
  try {
    if (!await mediaObjectExists(key)) return null
    return await createMediaDownloadUrl({ key, contentType: POST_VIDEO_POSTER_MIME, contentDisposition: 'inline', cacheWindow: true })
  } catch {
    return null
  }
}

export const mobileVideoUrls: MobileVideoUrls = {
  videoUrl: (storagePath, mimeType) => cdnFileUrl(storagePath, mimeType),
  async posterUrls(paths) {
    const entries = await Promise.all(paths.map(async (path) => [path, await videoPosterUrl(path)] as const))
    return new Map(entries.flatMap(([path, url]) => url ? [[path, url] as const] : []))
  },
}
