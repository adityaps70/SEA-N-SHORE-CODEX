import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * App sign-up bot check (owner, 13 Dec 2026): the one-time challenge the app has Apple or Google vouch for.
 *
 * The server hands out `c1.<expires ms>.<random>.<HMAC>` (key purpose `mobile-integrity-challenge`), good for five
 * minutes, with nothing stored. The app then asks Apple (App Attest) or Google (Play Integrity) to vouch for
 * `integrityClientData(challenge, email)`: the challenge AND the sign-up email, so one proof cannot be reused to create
 * other accounts. Both sides normalise the email the same way (trimmed, lower case).
 */
export const INTEGRITY_CHALLENGE_TTL_MS = 5 * 60_000
const VERSION = 'c1'

function signature(key: Buffer, expiresAt: number, nonce: string) {
  return createHmac('sha256', key).update(`sea-n-shore/mobile-integrity-challenge/${VERSION}|${expiresAt}|${nonce}`).digest('hex')
}

export function issueIntegrityChallenge(key: Buffer, now: number) {
  const expiresAt = now + INTEGRITY_CHALLENGE_TTL_MS
  const nonce = randomBytes(18).toString('base64url')
  return `${VERSION}.${expiresAt}.${nonce}.${signature(key, expiresAt, nonce)}`
}

export function verifyIntegrityChallenge(key: Buffer, challenge: string, now: number) {
  const match = /^c1\.(\d{13})\.([A-Za-z0-9_-]{24})\.([0-9a-f]{64})$/.exec(challenge)
  if (!match) return false
  const expiresAt = Number(match[1])
  if (!(expiresAt > now) || expiresAt - now > INTEGRITY_CHALLENGE_TTL_MS) return false
  const wanted = Buffer.from(signature(key, expiresAt, match[2]!), 'hex')
  const actual = Buffer.from(match[3]!, 'hex')
  return wanted.length === actual.length && timingSafeEqual(wanted, actual)
}

/** What the app has Apple or Google vouch for (the app builds the same string: sea-n-shore-mobile src/lib/integrity). */
export function integrityClientData(challenge: string, email: string) {
  return `sea-n-shore/app-sign-up/v1|${challenge}|${email.trim().toLowerCase()}`
}

/** Play Integrity's requestHash: the SHA-256 of the client data, in hex. */
export function integrityRequestHash(clientData: string) {
  return createHash('sha256').update(clientData, 'utf8').digest('hex')
}
