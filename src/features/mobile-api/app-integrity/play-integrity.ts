import { createSign } from 'node:crypto'
import type { IntegrityResult } from './app-attest'

/**
 * Google Play Integrity (Android, standard requests): the app asks Google for a token bound to our requestHash;
 * the server has Google decrypt it (decodeIntegrityToken, with a Google Cloud service account kept in AWS Secrets
 * Manager) and checks the verdict:
 * - the request is for net.seanshore.app, with OUR requestHash, made within the last ten minutes;
 * - Google Play recognises the app (PLAY_RECOGNIZED: the genuine app, as installed from Play), signed with our key
 *   when the signing certificate digests are configured;
 * - the device MEETS_DEVICE_INTEGRITY (a genuine Android device with Google Play services).
 */
export const PLAY_INTEGRITY_MAX_AGE_MS = 10 * 60_000

export type PlayIntegrityPayload = {
  requestDetails?: { requestPackageName?: string; requestHash?: string; timestampMillis?: string | number }
  appIntegrity?: { appRecognitionVerdict?: string; packageName?: string; certificateSha256Digest?: string[] }
  deviceIntegrity?: { deviceRecognitionVerdict?: string[] }
}

export type PlayIntegrityConfig = {
  packageName: string
  /** The app signing key's SHA-256 digests as Google reports them (base64url); empty skips this check. */
  certificateDigests: string[]
}

const normaliseDigest = (value: string) => value.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')

export function checkPlayIntegrityVerdict(payload: PlayIntegrityPayload, input: {
  requestHash: string
  config: PlayIntegrityConfig
  now: number
}): IntegrityResult {
  const request = payload.requestDetails
  if (request?.requestPackageName !== input.config.packageName) return { ok: false, reason: 'package' }
  if (request.requestHash !== input.requestHash) return { ok: false, reason: 'request_hash' }
  const issuedAt = Number(request.timestampMillis)
  if (!Number.isFinite(issuedAt) || input.now - issuedAt > PLAY_INTEGRITY_MAX_AGE_MS || issuedAt - input.now > 60_000) {
    return { ok: false, reason: 'stale' }
  }
  const app = payload.appIntegrity
  if (app?.appRecognitionVerdict !== 'PLAY_RECOGNIZED') return { ok: false, reason: 'app_not_recognized' }
  if (app.packageName !== input.config.packageName) return { ok: false, reason: 'app_package' }
  if (input.config.certificateDigests.length > 0) {
    const wanted = new Set(input.config.certificateDigests.map(normaliseDigest))
    if (!(app.certificateSha256Digest ?? []).some((digest) => wanted.has(normaliseDigest(digest)))) return { ok: false, reason: 'signing_key' }
  }
  if (!(payload.deviceIntegrity?.deviceRecognitionVerdict ?? []).includes('MEETS_DEVICE_INTEGRITY')) return { ok: false, reason: 'device' }
  return { ok: true }
}

export type GoogleServiceAccount = { client_email: string; private_key: string }

/** Parses the service account JSON from Secrets Manager; null when it is missing or not a service account key. */
export function parseServiceAccount(json: string | null | undefined): GoogleServiceAccount | null {
  if (!json?.trim()) return null
  try {
    const value = JSON.parse(json) as Partial<GoogleServiceAccount> & { type?: string }
    if (value.type !== 'service_account' || typeof value.client_email !== 'string' || typeof value.private_key !== 'string') return null
    return { client_email: value.client_email, private_key: value.private_key }
  } catch {
    return null
  }
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'https://www.googleapis.com/auth/playintegrity'

/**
 * Decodes an integrity token with Google: a service account access token (OAuth 2.0 JWT bearer grant, cached until
 * a minute before it expires), then POST playintegrity.googleapis.com/v1/<package>:decodeIntegrityToken.
 */
export function createPlayIntegrityDecoder(input: {
  serviceAccount: GoogleServiceAccount
  packageName: string
  fetchImpl?: typeof fetch
  now?: () => number
}) {
  const fetchImpl = input.fetchImpl ?? fetch
  const now = input.now ?? (() => Date.now())
  let cached: { token: string; expiresAt: number } | null = null

  async function accessToken() {
    if (cached && cached.expiresAt - 60_000 > now()) return cached.token
    const issuedAt = Math.floor(now() / 1000)
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
      iss: input.serviceAccount.client_email,
      scope: SCOPE,
      aud: TOKEN_URL,
      iat: issuedAt,
      exp: issuedAt + 3600,
    })}`
    const signature = createSign('RSA-SHA256').update(unsigned).sign(input.serviceAccount.private_key).toString('base64url')
    const response = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
      signal: AbortSignal.timeout(8_000),
    })
    if (!response.ok) throw new Error(`google_token_${response.status}`)
    const body = await response.json() as { access_token?: string; expires_in?: number }
    if (!body.access_token) throw new Error('google_token_missing')
    cached = { token: body.access_token, expiresAt: now() + (body.expires_in ?? 3600) * 1000 }
    return cached.token
  }

  return async function decodeIntegrityToken(integrityToken: string): Promise<PlayIntegrityPayload> {
    const response = await fetchImpl(`https://playintegrity.googleapis.com/v1/${encodeURIComponent(input.packageName)}:decodeIntegrityToken`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ integrity_token: integrityToken }),
      signal: AbortSignal.timeout(8_000),
    })
    if (!response.ok) throw new Error(`play_integrity_${response.status}`)
    const body = await response.json() as { tokenPayloadExternal?: PlayIntegrityPayload }
    if (!body.tokenPayloadExternal) throw new Error('play_integrity_payload_missing')
    return body.tokenPayloadExternal
  }
}
