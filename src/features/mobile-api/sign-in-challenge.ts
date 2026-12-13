import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/**
 * Mobile app (API v1): the authenticator-code step of a password sign-in.
 *
 * After a correct password, Cognito answers with a short-lived session for the code step. The web keeps it in
 * httpOnly cookies; the app has none, so the server hands the app this sealed challenge instead (AES-256-GCM with
 * its own key, `mobile-sign-in-challenge`). The app cannot read or change it, it names the member it was made for,
 * and it is refused after CHALLENGE_TTL_SECONDS (Cognito's own session lasts 3 minutes).
 */
export const CHALLENGE_TTL_SECONDS = 3 * 60
const VERSION = 'm1'
const AAD = Buffer.from(`sea-n-shore/mobile-sign-in-challenge/${VERSION}`)

export type SignInChallenge = { session: string; username: string }

type Payload = { s: string; u: string; t: number }

export function sealSignInChallenge(key: Buffer, challenge: SignInChallenge, issuedAt: number): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(AAD)
  const payload: Payload = { s: challenge.session, u: challenge.username, t: issuedAt }
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
  return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.')
}

/** The challenge, or null when it does not open (another key, changed, not ours) or is older than the limit. */
export function openSignInChallenge(key: Buffer, sealed: string, now: number): SignInChallenge | null {
  const [version, iv, tag, body, extra] = sealed.split('.')
  if (version !== VERSION || !iv || !tag || !body || extra !== undefined) return null
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))
    decipher.setAAD(AAD)
    decipher.setAuthTag(Buffer.from(tag, 'base64url'))
    const payload = JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8')) as Payload
    if (typeof payload.s !== 'string' || typeof payload.u !== 'string' || typeof payload.t !== 'number') return null
    const age = now - payload.t
    if (age < 0 || age > CHALLENGE_TTL_SECONDS * 1000) return null
    return { session: payload.s, username: payload.u }
  } catch {
    return null
  }
}
