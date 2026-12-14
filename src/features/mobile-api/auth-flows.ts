import { z } from 'zod'
import { CognitoOAuthExchangeError } from '@/lib/auth/cognito-oauth'
import { CognitoApiError, type CognitoAuthenticationResult, type CognitoSignInResult } from '@/lib/auth/cognito-api'
import type { RefreshExchangeResult } from '@/lib/auth/cognito-session'
import { normalizeAuthenticatorCode } from '@/features/auth/mfa-sign-in'
import { mobileError, mobileJson, readMobileJsonBody } from './http'
import { MOBILE_AUTH_REDIRECT_URI, MOBILE_AUTH_REDIRECT_URIS } from './config'
import { openSignInChallenge, sealSignInChallenge } from './sign-in-challenge'

type MobileAuthRedirectUri = (typeof MOBILE_AUTH_REDIRECT_URIS)[number]

/**
 * Mobile app (API v1, Dec 2026): email and password sign-in, the authenticator-code step, token refresh and sign-out
 * for the native app. Google sign-in: the app runs Cognito's hosted sign-in in the system browser (PKCE, the "mobile"
 * app client) and sends the code it gets back here, so the server makes the exchange and answers with the same tokens
 * as a password sign-in. Sign in with Apple comes in a later PR.
 *
 * The same rules as the web:
 * - Wrong email or wrong password get the same answer (`invalid_credentials`), so the API never says whether an
 *   account exists.
 * - Refresh goes through the web's own exchange (createRefreshExchange): rotation, reuse detection and the recovery
 *   of a renewal the device never received. A reused or refused token ends the sign-in (`session_ended`).
 * - Sign-out is per device: this device's session row is signed out and its refresh token revoked at Cognito; other
 *   devices stay signed in.
 * - Tokens are only ever returned in the response body, never logged. The ID token is not returned: the app needs
 *   only the access token (for `Authorization: Bearer`) and the refresh token (kept in the device keychain).
 *
 * Errors the app must tell apart: `session_ended` (sign in again) versus `temporarily_unavailable` (keep the tokens
 * and retry later; a seafarer on a ship's slow link must not be signed out by a timeout).
 */
export type MobileAuthFlowsApi = {
  signIn(input: { username: string; password: string }): Promise<CognitoSignInResult>
  respondToSoftwareTokenMfa(input: { username: string; session: string; code: string }): Promise<CognitoAuthenticationResult>
  revokeToken(refreshToken: string): Promise<void>
}

export type MobileAuthFlowsDependencies = {
  /** The Cognito API for the app's own client; null when the mobile client is not configured yet. */
  api: () => MobileAuthFlowsApi | null
  exchangeRefreshToken: (refreshToken: string) => Promise<RefreshExchangeResult>
  /**
   * Exchanges the code from the app's Google sign-in (hosted sign-in, PKCE) at Cognito, for the app's client and its
   * registered redirect; null when the server has no Google sign-in for the app (GET /config then offers none).
   */
  googleExchange?: () => ((input: { code: string; verifier: string; redirectUri: MobileAuthRedirectUri }) => Promise<CognitoAuthenticationResult>) | null
  /** The key that seals the authenticator-code step; null when the server secret is missing (that step then fails closed). */
  challengeKey: () => Buffer | null
  /** Signs out this device's session row, from its (still valid) access token. Never throws. */
  endDeviceSession: (request: Request) => Promise<void>
  now?: () => number
  log?: (event: string, detail: Record<string, unknown>) => void
}

const email = z.string().trim().toLowerCase().email().max(254)
const signInBody = z.object({ email, password: z.string().min(1).max(72) })
const mfaBody = z.object({ challenge: z.string().min(1).max(8192), code: z.string().max(20) })
// Cognito refresh tokens are JWE strings (five base64url parts); anything else is never sent to Cognito.
const refreshToken = z.string().regex(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]*){4}$/).max(8192)
const refreshBody = z.object({ refreshToken })
const signOutBody = z.object({ refreshToken: refreshToken.optional() })
// Cognito's codes are UUIDs; the verifier is RFC 7636's (43 to 128 unreserved characters).
const googleBody = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{8,512}$/),
  codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  // The redirect the app's browser step used (the store app's or the staff test build's); the code exchange must
  // repeat it. Older apps send none: the store app's.
  redirectUri: z.enum(MOBILE_AUTH_REDIRECT_URIS).optional(),
})

export const MOBILE_AUTH_MESSAGES = {
  invalidRequest: 'Enter your email and password.',
  invalidCredentials: 'Email or password is incorrect.',
  emailNotConfirmed: 'Confirm your email address first, using the code we sent you. Then sign in.',
  passwordResetRequired: 'You need to set a new password. Use “Forgot password” to get a reset code.',
  passwordChangeRequired: 'You need to set a new password on the Sea N Shore website before signing in here.',
  mfaInvalidCode: 'Enter the 6-digit code from your authenticator app.',
  mfaWrongCode: 'That code didn’t match. Enter the current 6-digit code from your authenticator app.',
  challengeExpired: 'Your sign-in session expired. Please sign in again.',
  tooMany: 'Too many attempts. Please wait a few minutes, then try again.',
  sessionEnded: 'Your sign-in has ended. Please sign in again.',
  unavailable: 'Sea N Shore can’t be reached right now. Please try again in a moment.',
  notAvailable: 'Signing in from the app isn’t available yet.',
  googleFailed: 'Google sign-in didn’t finish. Please try again.',
} as const

type Tokens = CognitoAuthenticationResult & { refreshToken: string }

/** The one sign-in answer (password, Google, Apple, refresh): access and refresh token, never the ID token. */
export function mobileTokensResponse(authentication: Tokens) {
  return mobileJson({
    tokens: {
      tokenType: 'Bearer',
      accessToken: authentication.accessToken,
      refreshToken: authentication.refreshToken,
      expiresIn: authentication.expiresIn,
    },
  })
}

function cognitoCode(error: unknown) {
  return error instanceof CognitoApiError ? error.code : null
}

const TOO_MANY = new Set(['TooManyRequestsException', 'LimitExceededException', 'TooManyFailedAttemptsException'])

export function createMobileAuthFlows(dependencies: MobileAuthFlowsDependencies) {
  const now = dependencies.now ?? (() => Date.now())
  const log = dependencies.log ?? ((event, detail) => console.warn(event, detail))

  function unavailable(operation: string, error: unknown) {
    log('[mobile_auth_unavailable]', { operation, reason: cognitoCode(error)?.replace(/Exception$/, '') ?? (error instanceof Error ? error.name : 'unknown') })
    return mobileError(503, 'temporarily_unavailable', MOBILE_AUTH_MESSAGES.unavailable, { 'Retry-After': '5' })
  }

  return {
    /** POST /api/mobile/v1/auth/sign-in `{ email, password }`: tokens, or `{ next: 'mfa', challenge }`. */
    async signIn(request: Request): Promise<Response> {
      const read = await readMobileJsonBody(request)
      if (!read.ok) return read.response
      const parsed = signInBody.safeParse(read.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', MOBILE_AUTH_MESSAGES.invalidRequest)

      const api = dependencies.api()
      if (!api) return mobileError(503, 'not_available', MOBILE_AUTH_MESSAGES.notAvailable)

      let result: CognitoSignInResult
      try {
        result = await api.signIn({ username: parsed.data.email, password: parsed.data.password })
      } catch (error) {
        const code = cognitoCode(error)
        if (code === 'NotAuthorizedException' || code === 'UserNotFoundException') {
          return mobileError(401, 'invalid_credentials', MOBILE_AUTH_MESSAGES.invalidCredentials)
        }
        if (code === 'UserNotConfirmedException') return mobileError(403, 'email_not_confirmed', MOBILE_AUTH_MESSAGES.emailNotConfirmed)
        if (code === 'PasswordResetRequiredException') {
          return mobileError(403, 'password_reset_required', MOBILE_AUTH_MESSAGES.passwordResetRequired)
        }
        if (code && TOO_MANY.has(code)) return mobileError(429, 'too_many_attempts', MOBILE_AUTH_MESSAGES.tooMany)
        return unavailable('sign_in', error)
      }

      if (result.kind === 'new-password-required') {
        // Only accounts an administrator created get this; they set their password once, on the website.
        return mobileError(403, 'password_change_required', MOBILE_AUTH_MESSAGES.passwordChangeRequired)
      }
      if (result.kind === 'software-token-mfa') {
        const key = dependencies.challengeKey()
        if (!key) {
          log('[mobile_auth_unavailable]', { operation: 'sign_in_challenge', reason: 'key_missing' })
          return mobileError(503, 'temporarily_unavailable', MOBILE_AUTH_MESSAGES.unavailable)
        }
        return mobileJson({
          next: 'mfa',
          challenge: sealSignInChallenge(key, { session: result.session, username: result.username }, now()),
        })
      }
      const tokens = result.authentication
      if (!tokens.refreshToken) return unavailable('sign_in', new Error('no_refresh_token'))
      return mobileTokensResponse({ ...tokens, refreshToken: tokens.refreshToken })
    },

    /**
     * POST /api/mobile/v1/auth/google `{ code, codeVerifier }`: tokens. A code Cognito turns down (used, expired, or
     * from another sign-in) answers 401 `sign_in_failed`: the app starts Google sign-in again. Nothing about the code is
     * logged.
     */
    async google(request: Request): Promise<Response> {
      const read = await readMobileJsonBody(request)
      if (!read.ok) return read.response
      const parsed = googleBody.safeParse(read.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', MOBILE_AUTH_MESSAGES.googleFailed)

      const exchange = dependencies.googleExchange?.() ?? null
      if (!exchange || !dependencies.api()) return mobileError(503, 'not_available', MOBILE_AUTH_MESSAGES.notAvailable)

      let tokens: CognitoAuthenticationResult
      try {
        tokens = await exchange({
          code: parsed.data.code,
          verifier: parsed.data.codeVerifier,
          redirectUri: parsed.data.redirectUri ?? MOBILE_AUTH_REDIRECT_URI,
        })
      } catch (error) {
        if (error instanceof CognitoOAuthExchangeError && error.refused) {
          return mobileError(401, 'sign_in_failed', MOBILE_AUTH_MESSAGES.googleFailed)
        }
        return unavailable('google', error)
      }
      if (!tokens.refreshToken) return unavailable('google', new Error('no_refresh_token'))
      return mobileTokensResponse({ ...tokens, refreshToken: tokens.refreshToken })
    },

    /** POST /api/mobile/v1/auth/mfa `{ challenge, code }`: tokens. */
    async confirmMfa(request: Request): Promise<Response> {
      const read = await readMobileJsonBody(request)
      if (!read.ok) return read.response
      const parsed = mfaBody.safeParse(read.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', MOBILE_AUTH_MESSAGES.mfaInvalidCode)
      const code = normalizeAuthenticatorCode(parsed.data.code)
      if (!code) return mobileError(400, 'invalid_request', MOBILE_AUTH_MESSAGES.mfaInvalidCode)

      const api = dependencies.api()
      if (!api) return mobileError(503, 'not_available', MOBILE_AUTH_MESSAGES.notAvailable)
      const key = dependencies.challengeKey()
      const challenge = key ? openSignInChallenge(key, parsed.data.challenge, now()) : null
      if (!challenge) return mobileError(401, 'challenge_expired', MOBILE_AUTH_MESSAGES.challengeExpired)

      try {
        const tokens = await api.respondToSoftwareTokenMfa({ ...challenge, code })
        if (!tokens.refreshToken) return unavailable('mfa', new Error('no_refresh_token'))
        return mobileTokensResponse({ ...tokens, refreshToken: tokens.refreshToken })
      } catch (error) {
        const errorCode = cognitoCode(error)
        if (errorCode === 'CodeMismatchException') return mobileError(400, 'mfa_code_invalid', MOBILE_AUTH_MESSAGES.mfaWrongCode)
        if (errorCode && TOO_MANY.has(errorCode)) return mobileError(429, 'too_many_attempts', MOBILE_AUTH_MESSAGES.tooMany)
        // Cognito answers an expired or already-used session with NotAuthorized / ExpiredCode.
        if (errorCode === 'NotAuthorizedException' || errorCode === 'ExpiredCodeException') {
          return mobileError(401, 'challenge_expired', MOBILE_AUTH_MESSAGES.challengeExpired)
        }
        return unavailable('mfa', error)
      }
    },

    /** POST /api/mobile/v1/auth/refresh `{ refreshToken }`: new tokens (the refresh token may rotate). */
    async refresh(request: Request): Promise<Response> {
      const read = await readMobileJsonBody(request)
      if (!read.ok) return read.response
      const parsed = refreshBody.safeParse(read.body)
      if (!parsed.success) return mobileError(401, 'session_ended', MOBILE_AUTH_MESSAGES.sessionEnded)
      if (!dependencies.api()) return mobileError(503, 'not_available', MOBILE_AUTH_MESSAGES.notAvailable)

      let result: RefreshExchangeResult
      try {
        result = await dependencies.exchangeRefreshToken(parsed.data.refreshToken)
      } catch (error) {
        return unavailable('refresh', error)
      }
      if (result.kind === 'ended') return mobileError(401, 'session_ended', MOBILE_AUTH_MESSAGES.sessionEnded)
      return mobileTokensResponse(result.authentication)
    },

    /**
     * POST /api/mobile/v1/auth/sign-out `{ refreshToken }` with the access token as `Authorization: Bearer`. Always
     * answers `{ signedOut: true }`: the app deletes its tokens whatever happens, and a sign-out must never fail.
     */
    async signOut(request: Request): Promise<Response> {
      const read = await readMobileJsonBody(request)
      const parsed = read.ok ? signOutBody.safeParse(read.body) : null
      await dependencies.endDeviceSession(request).catch(() => undefined)
      const token = parsed?.success ? parsed.data.refreshToken : undefined
      const api = dependencies.api()
      if (token && api) {
        try {
          await api.revokeToken(token)
        } catch (error) {
          // Cognito may have ended it already; the session row above is what the server checks.
          log('[mobile_auth_revoke_failed]', { reason: cognitoCode(error)?.replace(/Exception$/, '') ?? 'unknown' })
        }
      }
      return mobileJson({ signedOut: true })
    },
  }
}

export type MobileAuthFlows = ReturnType<typeof createMobileAuthFlows>
