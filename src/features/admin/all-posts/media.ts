import { createMediaDownloadUrl } from '@/lib/aws/storage'
import { cdnFileUrl, cdnImageSrc } from '@/lib/media-cdn/media-cdn'
import { videoPosterUrl } from '@/features/mobile-api/video-urls'
import type { AllPostsMediaItem } from './repository'

/**
 * Admin › All posts: links to a post's files, made on the server for posts the page already returned for this admin
 * (platform, or a country admin's countries). They are the feed's own kinds of signed link, made here because the
 * feed's /api/feed-media route applies member visibility (blocks, private communities), which an administrator
 * reviewing every post must not be held to:
 * - photos: the signed media-CDN size the feed shows as the thumbnail, and the original (a signed storage link) to
 *   open full size;
 * - videos: the signed media-CDN copy (a signed storage link when the CDN cannot sign it), and the poster frame the
 *   website's player shows, when the video has one;
 * - documents: a signed storage link that opens the PDF in the browser.
 * Signed links expire (hour-stable windows), so a page left open stops loading files until it is reloaded. A file
 * whose link cannot be made shows as unavailable; it never stops the page.
 */
export type AllPostsMediaView =
  | { kind: 'image'; id: string; thumbnailUrl: string | null; fullUrl: string | null; altText: string | null }
  | { kind: 'video'; id: string; url: string | null; posterUrl: string | null; mimeType: string }
  | { kind: 'document'; id: string; url: string | null; fileName: string | null; mimeType: string; pageCount: number | null }

export type AllPostsMediaSigner = (items: AllPostsMediaItem[]) => Promise<Map<string, AllPostsMediaView>>

/** The thumbnail width asked of the media CDN (it serves 320, 768 or 1600). */
export const ALL_POSTS_THUMBNAIL_WIDTH = 768

export function allPostsMediaKind(mimeType: string): AllPostsMediaView['kind'] {
  if (mimeType.startsWith('image/')) return 'image'
  if (mimeType.startsWith('video/')) return 'video'
  return 'document'
}

type SignerDependencies = {
  imageThumbnail: (storagePath: string) => string | null
  videoFile: (storagePath: string, mimeType: string) => string | null
  original: (storagePath: string, mimeType: string) => Promise<string>
  poster: (videoStoragePath: string) => Promise<string | null>
}

export function createAllPostsMediaSigner(deps: SignerDependencies): AllPostsMediaSigner {
  async function originalOrNull(item: AllPostsMediaItem) {
    try {
      return await deps.original(item.storagePath, item.mimeType)
    } catch {
      return null
    }
  }

  async function view(item: AllPostsMediaItem): Promise<AllPostsMediaView> {
    const kind = allPostsMediaKind(item.mimeType)
    if (kind === 'image') {
      const fullUrl = await originalOrNull(item)
      return { kind, id: item.id, thumbnailUrl: deps.imageThumbnail(item.storagePath) ?? fullUrl, fullUrl, altText: item.altText }
    }
    if (kind === 'video') {
      const cdnUrl = deps.videoFile(item.storagePath, item.mimeType)
      const [url, posterUrl] = await Promise.all([
        cdnUrl ? Promise.resolve(cdnUrl) : originalOrNull(item),
        deps.poster(item.storagePath).catch(() => null),
      ])
      return { kind, id: item.id, url, posterUrl, mimeType: item.mimeType }
    }
    return { kind, id: item.id, url: await originalOrNull(item), fileName: item.fileName, mimeType: item.mimeType, pageCount: item.pageCount }
  }

  return async (items) => new Map(await Promise.all(items.map(async (item) => [item.id, await view(item)] as const)))
}

export const signAllPostsMedia = createAllPostsMediaSigner({
  imageThumbnail: (storagePath) => cdnImageSrc(storagePath, ALL_POSTS_THUMBNAIL_WIDTH),
  videoFile: (storagePath, mimeType) => cdnFileUrl(storagePath, mimeType),
  original: (storagePath, mimeType) => createMediaDownloadUrl({ key: storagePath, contentType: mimeType, contentDisposition: 'inline', cacheWindow: true }),
  poster: videoPosterUrl,
})
