import { HELP_VIDEO_SLOTS, findConfiguredHelpVideo } from '@/features/help/how-to-videos'
import { createMediaDownloadUrl, getMediaObject } from '@/lib/aws/storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NOT_FOUND_HEADERS = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' }
const MAX_CAPTION_BYTES = 2 * 1024 * 1024

const POSTER_TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }

function notFound() {
  return new Response(null, { status: 404, headers: NOT_FOUND_HEADERS })
}

function redirectTo(location: string) {
  return new Response(null, {
    status: 302,
    headers: {
      location,
      'cache-control': 'private, max-age=1800',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
  })
}

/**
 * The Help centre's how-to videos (src/features/help/how-to-videos.ts), for anyone, signed in or not. Only a
 * configured slot's own keys are served; any other slug or asset is a 404 without touching S3.
 *
 * - `video`: a redirect to an hour-stable signed S3 link with `Content-Type: video/mp4`. S3 answers Range requests,
 *   so the player can seek (iOS needs this), and nothing streams through the web task.
 * - `poster`: the same for the poster image.
 * - `captions`: the WebVTT file from this site's own address, because a <track> must be same-origin (the media
 *   bucket allows cross-origin uploads only).
 */
export async function GET(_request: Request, context: { params: Promise<{ slug: string; asset: string }> }): Promise<Response> {
  const { slug, asset } = await context.params
  const video = findConfiguredHelpVideo(slug, HELP_VIDEO_SLOTS)
  if (!video) return notFound()

  try {
    if (asset === 'video') {
      return redirectTo(await createMediaDownloadUrl({ key: video.videoKey, contentType: 'video/mp4', contentDisposition: 'inline', cacheWindow: true }))
    }
    if (asset === 'poster') {
      const contentType = POSTER_TYPES[video.posterKey.split('.').pop()?.toLowerCase() ?? '']
      if (!video.posterKey || !contentType) return notFound()
      return redirectTo(await createMediaDownloadUrl({ key: video.posterKey, contentType, contentDisposition: 'inline', cacheWindow: true }))
    }
    if (asset === 'captions') {
      if (!video.captionsKey) return notFound()
      const object = await getMediaObject({ key: video.captionsKey, maxBytes: MAX_CAPTION_BYTES })
      const text = new TextDecoder('utf-8').decode(object.body).replace(/^﻿/, '')
      if (!text.startsWith('WEBVTT')) return notFound()
      return new Response(text, {
        status: 200,
        headers: {
          'content-type': 'text/vtt; charset=utf-8',
          'cache-control': 'public, max-age=300',
          'x-content-type-options': 'nosniff',
        },
      })
    }
    return notFound()
  } catch {
    return notFound()
  }
}
