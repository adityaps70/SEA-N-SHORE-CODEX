import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { siteOrigin } from '@/features/learning/course-seo'
import { configuredValue } from './google-config'
import { GoogleApiError, SEARCH_CONSOLE_SCOPE } from './google-client'

/**
 * SEO round 1 (10, fallback): "Connect Google account" on Admin › SEO. When Search Console will not accept the
 * service account, a Search Console owner signs in once with Google (read-only Search Console scope, offline access).
 * The refresh token Google returns is sealed (AES-256-GCM) before it is stored (migration 0122) and is never logged,
 * shown or kept anywhere unsealed. The worker uses the service account when it works and this sign-in otherwise.
 *
 * Secrets (SSM, never in the repository), on the web task (connect, disconnect) and the worker (refresh):
 * - GOOGLE_SEO_OAUTH_CLIENT_ID and GOOGLE_SEO_OAUTH_CLIENT_SECRET: the Google Cloud OAuth client (type Web application).
 * - GOOGLE_SEO_TOKEN_KEY: at least 32 random characters. The sealing key is derived from it; changing it means
 *   connecting again.
 * Each counts as unset while its SSM parameter still holds the placeholder (configuredValue, google-config.ts).
 */
export type GoogleOAuthConfig = { clientId: string; clientSecret: string; tokenKey: Buffer }

const MIN_KEY_LENGTH = 32
const SEAL_VERSION = 'g1'
const SEAL_AAD = Buffer.from('sea-n-shore/seo-google-connection/refresh-token/g1')
const TOKEN_URI = 'https://oauth2.googleapis.com/token'
const AUTH_URI = 'https://accounts.google.com/o/oauth2/v2/auth'
const REVOKE_URI = 'https://oauth2.googleapis.com/revoke'

/** Where Google sends the administrator back after signing in. Add exactly this to the OAuth client's redirect URIs. */
export const GOOGLE_OAUTH_CALLBACK_PATH = '/api/admin/seo/google/callback'
/** The short-lived cookie that ties Google's answer to the sign-in this browser started. */
export const GOOGLE_OAUTH_STATE_COOKIE = 'sns_seo_google_state'
export const GOOGLE_OAUTH_STATE_MAX_AGE_SECONDS = 600

type Fetch = typeof fetch

/** Marks a refresh error from the connected Google account, so the dashboard says which sign-in needs attention. */
export const CONNECTED_SUFFIX = '@connected'

export function deriveTokenKey(secret: string | null | undefined): Buffer | null {
  const value = configuredValue(secret)
  if (!value || value.length < MIN_KEY_LENGTH) return null
  return createHmac('sha256', value).update('sea-n-shore/seo-google-connection/v1').digest()
}

export function googleOAuthConfig(env: Record<string, string | undefined> = process.env): GoogleOAuthConfig | null {
  const clientId = configuredValue(env.GOOGLE_SEO_OAUTH_CLIENT_ID)
  const clientSecret = configuredValue(env.GOOGLE_SEO_OAUTH_CLIENT_SECRET)
  const tokenKey = deriveTokenKey(env.GOOGLE_SEO_TOKEN_KEY)
  if (!clientId || !clientSecret || !tokenKey) return null
  return { clientId, clientSecret, tokenKey }
}

export function googleOAuthRedirectUri(origin = siteOrigin()) {
  return `${origin.replace(/\/+$/, '')}${GOOGLE_OAUTH_CALLBACK_PATH}`
}

export function sealRefreshToken(key: Buffer, refreshToken: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(SEAL_AAD)
  const body = Buffer.concat([cipher.update(refreshToken, 'utf8'), cipher.final()])
  return [SEAL_VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.')
}

/** The refresh token, or null when the seal does not open (another key, or tampered). */
export function unsealRefreshToken(key: Buffer, sealed: string): string | null {
  const [version, iv, tag, body] = sealed.split('.')
  if (version !== SEAL_VERSION || !iv || !tag || !body) return null
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))
    decipher.setAAD(SEAL_AAD)
    decipher.setAuthTag(Buffer.from(tag, 'base64url'))
    const token = Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8')
    return token || null
  } catch {
    return null
  }
}

export function newOAuthState() {
  return randomBytes(32).toString('base64url')
}

export function sameOAuthState(expected: string | null | undefined, received: string | null | undefined) {
  if (!expected || !received || expected.length !== received.length) return false
  return timingSafeEqual(Buffer.from(expected), Buffer.from(received))
}

/** Google's sign-in page: read-only Search Console access, a refresh token (offline) and the consent screen each time. */
export function googleAuthorizationUrl(input: { clientId: string; redirectUri: string; state: string }) {
  const params = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: 'code',
    scope: SEARCH_CONSOLE_SCOPE,
    access_type: 'offline',
    // Always show consent, so Google always returns a refresh token (it omits it on a repeat sign-in otherwise).
    prompt: 'consent',
    include_granted_scopes: 'false',
    state: input.state,
  })
  return `${AUTH_URI}?${params.toString()}`
}

async function reason(response: Response) {
  try {
    const body = await response.json() as { error?: string | { status?: string } }
    return typeof body.error === 'string' ? body.error : body.error?.status ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

/** Swaps the one-time code for tokens. Only the refresh token is kept, and only when the Search Console scope was granted. */
export async function exchangeAuthorizationCode(input: { config: GoogleOAuthConfig; code: string; redirectUri: string; fetch?: Fetch }) {
  const response = await (input.fetch ?? fetch)(TOKEN_URI, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.code,
      client_id: input.config.clientId,
      client_secret: input.config.clientSecret,
      redirect_uri: input.redirectUri,
    }).toString(),
  })
  if (!response.ok) throw new GoogleApiError('token', response.status, await reason(response))
  const body = await response.json() as { access_token?: string; refresh_token?: string; scope?: string }
  const scopes = (body.scope ?? '').split(/\s+/)
  return {
    accessToken: body.access_token ?? null,
    refreshToken: body.refresh_token ?? null,
    scopeGranted: scopes.includes(SEARCH_CONSOLE_SCOPE),
  }
}

/** A one-hour access token from the stored refresh token. */
export async function refreshAccessToken(input: { config: GoogleOAuthConfig; refreshToken: string; fetch?: Fetch }) {
  const response = await (input.fetch ?? fetch)(TOKEN_URI, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: input.refreshToken,
      client_id: input.config.clientId,
      client_secret: input.config.clientSecret,
    }).toString(),
  })
  if (!response.ok) throw new GoogleApiError('token', response.status, await reason(response))
  const body = await response.json() as { access_token?: string; expires_in?: number }
  if (!body.access_token) throw new GoogleApiError('token', 500, 'no_token')
  return { accessToken: body.access_token, expiresIn: body.expires_in ?? 3600 }
}

/** Best effort: Google forgets the token. A failure here never blocks Disconnect. */
export async function revokeRefreshToken(input: { refreshToken: string; fetch?: Fetch }) {
  try {
    const response = await (input.fetch ?? fetch)(REVOKE_URI, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: input.refreshToken }).toString(),
    })
    return response.ok
  } catch {
    return false
  }
}

export type SearchConsolePermission = 'siteOwner' | 'siteFullUser' | 'siteRestrictedUser' | 'siteUnverifiedUser'

/** The signed-in account's permission on the property, or null when the account cannot see it. */
export async function searchConsolePermission(input: { accessToken: string; property: string; fetch?: Fetch }): Promise<SearchConsolePermission | null> {
  const response = await (input.fetch ?? fetch)('https://www.googleapis.com/webmasters/v3/sites', {
    headers: { Authorization: `Bearer ${input.accessToken}` },
  })
  if (!response.ok) throw new GoogleApiError('search_analytics', response.status, await reason(response))
  const body = await response.json() as { siteEntry?: Array<{ siteUrl?: string; permissionLevel?: string }> }
  const entry = (body.siteEntry ?? []).find((site) => site.siteUrl === input.property)
  if (!entry || entry.permissionLevel === 'siteUnverifiedUser') return null
  return (entry.permissionLevel as SearchConsolePermission | undefined) ?? null
}
