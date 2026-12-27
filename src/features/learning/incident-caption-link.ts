import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'

/**
 * Incident Investigation, members only (owner, 26 Dec): the app's video player loads an incident's WebVTT captions
 * straight from a URL and cannot send its Bearer token with that request (it downloads the file plainly). So the signed-in mobile incident route hands
 * out a short-lived signed caption address instead: /api/learn/captions/<lessonId>?exp=<unix seconds>&sig=<signature>.
 * The captions route accepts a valid signature for one thing only: the captions of a published video of a published
 * incident (caption-repository.ts, incidentCaptionPath). Real courses keep their own rules and never take a signature.
 *
 * No new secret: the key is derived (HKDF, its own label) from the realtime ticket secret the web task already holds,
 * the same way the SCORM content links are (scorm-content-link.ts). Without that secret no address is issued and the
 * captions route refuses every signature.
 */

/**
 * Two hours: never shorter than the incident's video address (a lesson rendition's CDN signature or the S3 read URL,
 * each good for one to two hours), as the app asked (26 Dec).
 */
export const INCIDENT_CAPTION_LINK_TTL_SECONDS = 2 * 60 * 60
const KEY_INFO = 'sea-n-shore/incident-caption-link/v1'
const SIGNATURE_LENGTH = 43
const EXPIRES_PATTERN = /^\d{10}$/
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/

type Environment = Record<string, string | undefined>

let cachedKey: { source: string; key: Buffer } | null = null

function captionLinkKey(environment: Environment = process.env): Buffer | null {
  const source = environment.REALTIME_TICKET_SECRET?.trim() || ''
  if (source.length < 32) return null
  if (cachedKey?.source === source) return cachedKey.key
  const key = Buffer.from(hkdfSync('sha256', source, Buffer.alloc(0), KEY_INFO, 32))
  cachedKey = { source, key }
  return key
}

function sign(key: Buffer, lessonId: string, expiresAt: number) {
  return createHmac('sha256', key).update(`incident-captions\n${lessonId}\n${expiresAt}`).digest('base64url').slice(0, SIGNATURE_LENGTH)
}

/** The signed caption address for one incident video, or null when signing is not configured. */
export function signedIncidentCaptionUrl(
  lessonId: string,
  origin: string,
  options: { now?: number; environment?: Environment } = {},
): string | null {
  const key = captionLinkKey(options.environment)
  if (!key) return null
  const expiresAt = Math.floor((options.now ?? Date.now()) / 1000) + INCIDENT_CAPTION_LINK_TTL_SECONDS
  const url = new URL(`/api/learn/captions/${lessonId}`, origin)
  url.searchParams.set('exp', String(expiresAt))
  url.searchParams.set('sig', sign(key, lessonId, expiresAt))
  return url.toString()
}

export type IncidentCaptionSignatureCheck =
  | { ok: true }
  | { ok: false; reason: 'absent' | 'not_configured' | 'malformed' | 'expired' | 'bad_signature' }

/** Checks the exp and sig query parameters of a caption request for this lesson. */
export function verifyIncidentCaptionSignature(
  lessonId: string,
  params: URLSearchParams,
  options: { now?: number; environment?: Environment } = {},
): IncidentCaptionSignatureCheck {
  const expiresRaw = params.get('exp')
  const signature = params.get('sig')
  if (expiresRaw === null && signature === null) return { ok: false, reason: 'absent' }
  const key = captionLinkKey(options.environment)
  if (!key) return { ok: false, reason: 'not_configured' }
  if (!expiresRaw || !signature || !EXPIRES_PATTERN.test(expiresRaw) || !SIGNATURE_PATTERN.test(signature)) {
    return { ok: false, reason: 'malformed' }
  }
  const expiresAt = Number(expiresRaw)
  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000)
  if (expiresAt <= nowSeconds || expiresAt > nowSeconds + INCIDENT_CAPTION_LINK_TTL_SECONDS) return { ok: false, reason: 'expired' }
  const expected = Buffer.from(sign(key, lessonId, expiresAt))
  const given = Buffer.from(signature)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'bad_signature' }
  return { ok: true }
}
