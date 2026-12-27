import { getVerifiedUser } from '@/features/auth/queries'
import { captionRepository } from '@/features/learning/caption-repository'
import { verifyIncidentCaptionSignature } from '@/features/learning/incident-caption-link'
import { getMediaObject } from '@/lib/aws/storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_CAPTION_BYTES = 2 * 1024 * 1024

/**
 * A video's WebVTT captions, from this site's own address so the player's <track> and transcript
 * can read them (the media bucket allows cross-origin uploads only). Enrolled learners once the
 * video is released to them, and anyone for a free-preview video of a real course (learning round A, A7).
 *
 * Incident Investigation is members only (owner, 26 Dec): any signed-in member reads an incident's captions; signed out
 * gets 404. The app's player cannot send its Bearer token for a captions track, so the signed-in mobile incident route
 * gives it a short-lived signed address (?exp=&sig=, incident-caption-link.ts) that this route accepts for a published
 * incident's video only. A signature that is present but expired, tampered or for another lesson is a 404 at once.
 */
export async function GET(request: Request, context: { params: Promise<{ lessonId: string }> }) {
  const { lessonId } = await context.params
  if (!UUID.test(lessonId)) return new Response('Not found', { status: 404 })

  const signature = verifyIncidentCaptionSignature(lessonId, new URL(request.url).searchParams)
  let path: string | null
  if (signature.ok) {
    path = await captionRepository.incidentCaptionPath(lessonId)
  } else if (signature.reason !== 'absent') {
    return new Response('Not found', { status: 404 })
  } else {
    const user = await getVerifiedUser()
    path = await captionRepository.captionPathForViewer(lessonId, user?.id ?? null)
  }
  if (!path) return new Response('Not found', { status: 404 })

  try {
    const object = await getMediaObject({ key: path, maxBytes: MAX_CAPTION_BYTES })
    const text = new TextDecoder('utf-8').decode(object.body).replace(/^﻿/, '')
    if (!text.startsWith('WEBVTT')) return new Response('Not found', { status: 404 })
    return new Response(text, {
      status: 200,
      headers: {
        'content-type': 'text/vtt; charset=utf-8',
        'cache-control': 'private, max-age=300',
        'x-content-type-options': 'nosniff',
      },
    })
  } catch {
    return new Response('Not found', { status: 404 })
  }
}
