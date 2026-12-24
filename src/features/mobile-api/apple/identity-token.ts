import { createHash, createPublicKey, timingSafeEqual, verify, type JsonWebKey } from 'node:crypto'

/**
 * Sign in with Apple: checks the identity token the app's native sheet returned (Apple's "Verifying a user"):
 * RS256 signature by one of Apple's published keys, issuer https://appleid.apple.com, audience = one of our bundle
 * ids (the store app, or the staff test build), not expired, and the nonce. The app generates a random nonce, gives Apple its SHA-256 (hex) and sends us the nonce
 * itself, so a token copied from somewhere else cannot be used without the nonce that only that device had.
 */
export const APPLE_ISSUER = 'https://appleid.apple.com'
export const APPLE_KEYS_URL = 'https://appleid.apple.com/auth/keys'
const CLOCK_SKEW_SECONDS = 60

export type AppleIdentity = {
  /** Apple's stable user id for our team. */
  subject: string
  /** The bundle id the token was issued for: one of the audiences we accept. */
  audience: string
  email: string | null
  emailVerified: boolean
  isPrivateEmail: boolean
}

export type AppleKeySource = (options?: { refresh?: boolean }) => Promise<JsonWebKey[]>

function decodePart(part: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

function claimTrue(value: unknown) {
  return value === true || value === 'true'
}

export function appleNonceHash(nonce: string) {
  return createHash('sha256').update(nonce, 'utf8').digest('hex')
}

function sameText(a: string, b: string) {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** The verified identity, or null for anything that is not a valid, current token for us and this nonce. */
export async function verifyAppleIdentityToken(
  token: string,
  input: { audiences: readonly string[]; nonce: string; now: number; keys: AppleKeySource },
): Promise<AppleIdentity | null> {
  const parts = token.split('.')
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string]
  const header = decodePart(headerPart)
  const claims = decodePart(payloadPart)
  if (!header || !claims || header.alg !== 'RS256' || typeof header.kid !== 'string') return null

  let jwk = (await input.keys()).find((key) => key.kid === header.kid)
  // Apple rotates its keys: an unknown key id is looked up once more, fresh.
  if (!jwk) jwk = (await input.keys({ refresh: true })).find((key) => key.kid === header.kid)
  if (!jwk || jwk.kty !== 'RSA') return null

  let valid = false
  try {
    valid = verify(
      'RSA-SHA256',
      Buffer.from(`${headerPart}.${payloadPart}`),
      createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(signaturePart, 'base64url'),
    )
  } catch {
    valid = false
  }
  if (!valid) return null

  const nowSeconds = Math.floor(input.now / 1000)
  const tokenAudiences: unknown[] = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  const audience = input.audiences.find((candidate) => tokenAudiences.includes(candidate))
  if (claims.iss !== APPLE_ISSUER || !audience) return null
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < nowSeconds) return null
  if (typeof claims.iat !== 'number' || claims.iat - CLOCK_SKEW_SECONDS > nowSeconds) return null
  if (typeof claims.sub !== 'string' || !/^[A-Za-z0-9._-]{1,255}$/.test(claims.sub)) return null
  if (typeof claims.nonce !== 'string' || !sameText(claims.nonce, appleNonceHash(input.nonce))) return null

  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : null
  return {
    subject: claims.sub,
    audience,
    email: email && email.length <= 254 && email.includes('@') ? email : null,
    emailVerified: claimTrue(claims.email_verified),
    isPrivateEmail: claimTrue(claims.is_private_email),
  }
}

/** Apple's public keys, kept for an hour; `refresh` fetches again (at most once a minute). */
export function createAppleKeySource(transport: typeof fetch = fetch, now: () => number = Date.now): AppleKeySource {
  let cached: { keys: JsonWebKey[]; fetchedAt: number } | null = null
  return async (options = {}) => {
    const age = cached ? now() - cached.fetchedAt : Infinity
    if (cached && age < 60 * 60_000 && !(options.refresh && age > 60_000)) return cached.keys
    const response = await transport(APPLE_KEYS_URL, { signal: AbortSignal.timeout(5_000) })
    if (!response.ok) throw new Error('apple_keys_unavailable')
    const body = await response.json() as { keys?: unknown }
    const keys = Array.isArray(body.keys) ? body.keys.filter((key): key is JsonWebKey => Boolean(key) && typeof key === 'object') : []
    if (!keys.length) throw new Error('apple_keys_unavailable')
    cached = { keys, fetchedAt: now() }
    return keys
  }
}
