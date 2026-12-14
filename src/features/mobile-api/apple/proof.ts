import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Sign in with Apple: the one-time proof the server answers Cognito's CUSTOM_AUTH challenge with, after it has
 * verified the member through Apple. The CreateAuthChallenge trigger makes a random `challenge` per sign-in attempt;
 * the proof binds the Cognito username, that challenge and a 2-minute expiry under APPLE_SIGN_IN_PROOF_KEY, so it is
 * useless for any other user or attempt. The app never sees it.
 *
 * Same format and HMAC string as infra/aws/app/lambda/cognito-apple-custom-auth.mjs, which verifies it (a contract
 * test pins the two together).
 */
export const APPLE_PROOF_TTL_MS = 2 * 60_000

function signatureOf(key: string, username: string, challenge: string, expiresAt: number) {
  return createHmac('sha256', key).update(`sns-apple-proof|v1|${username}|${challenge}|${expiresAt}`).digest('hex')
}

/** "v1.<expires ms>.<hex HMAC>". */
export function createAppleProof(key: string, username: string, challenge: string, now: number) {
  const expiresAt = now + APPLE_PROOF_TTL_MS
  return `v1.${expiresAt}.${signatureOf(key, username, challenge, expiresAt)}`
}

export function verifyAppleProof(key: string, username: string, challenge: string, proof: string, now: number) {
  const match = /^v1\.(\d{13})\.([0-9a-f]{64})$/.exec(proof)
  if (!match) return false
  const expiresAt = Number(match[1])
  if (!(expiresAt > now) || expiresAt - now > APPLE_PROOF_TTL_MS) return false
  const wanted = Buffer.from(signatureOf(key, username, challenge, expiresAt), 'hex')
  const actual = Buffer.from(match[2]!, 'hex')
  return wanted.length === actual.length && timingSafeEqual(wanted, actual)
}
