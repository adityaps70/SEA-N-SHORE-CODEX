import { sign } from 'node:crypto'
import type { AppleSignInConfig } from './config'

/**
 * Sign in with Apple: Apple's token and revoke endpoints ("Generate and validate tokens", "Revoke tokens"), with a
 * client secret signed by the "Sign in with Apple" key for each call (ES256, valid 5 minutes). The authorization code
 * from the app is exchanged once, at sign-in, for Apple's refresh token, which is kept encrypted (token-vault.ts) so
 * the account deletion can revoke it, as Apple requires.
 */
export const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token'
export const APPLE_REVOKE_URL = 'https://appleid.apple.com/auth/revoke'
const REQUEST_TIMEOUT_MS = 8_000

export class AppleTokenError extends Error {
  /** True when Apple answered and turned the code or token down; false when Apple could not be reached. */
  constructor(readonly refused: boolean) {
    super('Apple token request failed.')
    this.name = 'AppleTokenError'
  }
}

function base64UrlJson(value: Record<string, unknown>) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

export function appleClientSecret(config: AppleSignInConfig, now: number) {
  const issuedAt = Math.floor(now / 1000)
  const unsigned = `${base64UrlJson({ alg: 'ES256', kid: config.keyId })}.${base64UrlJson({
    iss: config.teamId,
    iat: issuedAt,
    exp: issuedAt + 300,
    aud: 'https://appleid.apple.com',
    sub: config.clientId,
  })}`
  const signature = sign('sha256', Buffer.from(unsigned), { key: config.privateKey, dsaEncoding: 'ieee-p1363' })
  return `${unsigned}.${signature.toString('base64url')}`
}

export function createAppleClient(config: AppleSignInConfig, dependencies: { transport?: typeof fetch; now?: () => number } = {}) {
  const transport = dependencies.transport ?? fetch
  const now = dependencies.now ?? Date.now

  async function post(url: string, fields: Record<string, string>) {
    try {
      return await transport(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: config.clientId, client_secret: appleClientSecret(config, now()), ...fields }).toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch {
      throw new AppleTokenError(false)
    }
  }

  return {
    /** The authorization code (single use, 5 minutes) for Apple's refresh token and the identity token's subject. */
    async exchangeCode(code: string): Promise<{ refreshToken: string; idToken: string | null }> {
      const response = await post(APPLE_TOKEN_URL, { grant_type: 'authorization_code', code })
      const body = await response.json().catch(() => ({})) as { refresh_token?: unknown; id_token?: unknown; error?: unknown }
      if (!response.ok) throw new AppleTokenError(response.status === 400 && body.error === 'invalid_grant')
      if (typeof body.refresh_token !== 'string' || !body.refresh_token) throw new AppleTokenError(false)
      return { refreshToken: body.refresh_token, idToken: typeof body.id_token === 'string' ? body.id_token : null }
    },

    /** Revokes Apple's refresh token: the member's Apple ID no longer lists Sea N Shore. Already revoked is fine. */
    async revokeRefreshToken(refreshToken: string): Promise<void> {
      const response = await post(APPLE_REVOKE_URL, { token: refreshToken, token_type_hint: 'refresh_token' })
      if (!response.ok) throw new AppleTokenError(response.status === 400)
    },
  }
}

export type AppleClient = ReturnType<typeof createAppleClient>
