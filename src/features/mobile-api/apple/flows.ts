import { z } from 'zod'
import { CognitoApiError, type CognitoSignInResult } from '@/lib/auth/cognito-api'
import { MOBILE_AUTH_MESSAGES, mobileTokensResponse } from '../auth-flows'
import { mobileError, mobileJson, readMobileJsonBody } from '../http'
import { sealSignInChallenge } from '../sign-in-challenge'
import { AppleAccountConflict, type AppleAccounts } from './accounts'
import { AppleTokenError, type AppleClient } from './apple-client'
import { APPLE_CLIENT_IDS, appleConfigFor, type AppleSignInConfig } from './config'
import { verifyAppleIdentityToken, type AppleKeySource } from './identity-token'
import { createAppleProof } from './proof'
import type { AppleSignInRepository } from './repository'
import { sealAppleToken } from './token-vault'

/**
 * POST /api/mobile/v1/auth/apple `{ identityToken, authorizationCode, nonce, fullName? }` (mobile app, Dec 2026).
 *
 * 1. Apple's identity token from the app's native sheet is checked here (identity-token.ts): signature, issuer,
 *    audience = one of our bundle ids (the store app or the staff test build), expiry and the nonce.
 * 2. The authorization code is exchanged at Apple, for the bundle id the identity token was issued for, for Apple's refresh token, kept encrypted for the revocation Apple
 *    requires when the account is deleted. The exchange must name the same Apple user.
 * 3. The Apple user becomes a Cognito user: the one recorded before, else the account with that verified email (the
 *    Google rule), else a new account (accounts.ts).
 * 4. Cognito signs that user in through CUSTOM_AUTH: the server answers the challenge with a one-time proof
 *    (proof.ts) that the Lambda checks. Members with an authenticator app get the same code step as a password
 *    sign-in, if Cognito asks for it.
 *
 * Answers: tokens (as every sign-in), `{ next: 'mfa', challenge }`, 401 `sign_in_failed` (start Apple again),
 * 409 `account_exists` (sign in with email and password instead), 503 `not_available` / `temporarily_unavailable`.
 * Nothing from Apple (tokens, code, email) is logged.
 */
export const APPLE_MESSAGES = {
  failed: 'Apple sign-in didn’t finish. Please try again.',
  emailMissing: 'Sea N Shore needs the email address from your Apple ID. In Settings › Apple ID › Sign in with Apple, remove Sea N Shore, then try again and choose to share or hide your email.',
  accountExists: 'An account with this email already exists. Sign in with your email and password.',
} as const

export type AppleCognitoApi = {
  startCustomAuth(username: string): Promise<{ session: string; username: string; challenge: string }>
  respondToCustomChallenge(input: { username: string; session: string; answer: string }): Promise<CognitoSignInResult>
}

export type AppleSignInDependencies = {
  config: () => AppleSignInConfig | null
  /** The Cognito API on the app's client; null until it is configured. */
  cognito: () => AppleCognitoApi | null
  keys: AppleKeySource
  appleClient: (config: AppleSignInConfig) => Pick<AppleClient, 'exchangeCode'>
  accounts: () => AppleAccounts | null
  repository: AppleSignInRepository
  /** Encrypts Apple's refresh token at rest; null when the server secret is missing (Apple sign-in then fails closed). */
  vaultKey: () => Buffer | null
  /** Seals the authenticator-code step (as the password sign-in). */
  challengeKey: () => Buffer | null
  now?: () => number
  log?: (event: string, detail: Record<string, unknown>) => void
}

const nameField = z.string().trim().max(100).optional().nullable()
const appleBody = z.object({
  identityToken: z.string().max(8192).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
  authorizationCode: z.string().regex(/^[A-Za-z0-9._-]{8,1024}$/),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
  fullName: z.object({ givenName: nameField, familyName: nameField }).optional().nullable(),
})

function displayName(fullName: z.infer<typeof appleBody>['fullName']) {
  const name = [fullName?.givenName, fullName?.familyName].map((part) => part?.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ')
  return name || null
}

/** The `sub` of the identity token Apple returned with the refresh token (straight from Apple over TLS). */
function subjectOf(idToken: string | null) {
  const payload = idToken?.split('.')[1]
  if (!payload) return null
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sub?: unknown }
    return typeof claims.sub === 'string' ? claims.sub : null
  } catch {
    return null
  }
}

function reason(error: unknown) {
  if (error instanceof CognitoApiError) return error.code.replace(/Exception$/, '')
  return error instanceof Error ? error.name : 'unknown'
}

export function createAppleSignIn(dependencies: AppleSignInDependencies) {
  const now = dependencies.now ?? (() => Date.now())
  const log = dependencies.log ?? ((event, detail) => console.warn(event, detail))

  function unavailable(stage: string, error: unknown) {
    log('[mobile_apple_sign_in_unavailable]', { stage, reason: reason(error) })
    return mobileError(503, 'temporarily_unavailable', MOBILE_AUTH_MESSAGES.unavailable, { 'Retry-After': '5' })
  }

  const failed = () => mobileError(401, 'sign_in_failed', APPLE_MESSAGES.failed)

  return async function signInWithApple(request: Request): Promise<Response> {
    const read = await readMobileJsonBody(request)
    if (!read.ok) return read.response
    const parsed = appleBody.safeParse(read.body)
    if (!parsed.success) return mobileError(400, 'invalid_request', APPLE_MESSAGES.failed)

    const config = dependencies.config()
    const cognito = dependencies.cognito()
    const accounts = dependencies.accounts()
    const vaultKey = dependencies.vaultKey()
    if (!config || !cognito || !accounts || !vaultKey) return mobileError(503, 'not_available', MOBILE_AUTH_MESSAGES.notAvailable)
    try {
      if (!await dependencies.repository.ready()) return mobileError(503, 'not_available', MOBILE_AUTH_MESSAGES.notAvailable)
    } catch (error) {
      return unavailable('store', error)
    }

    // 1. Apple's identity token.
    let identity: Awaited<ReturnType<typeof verifyAppleIdentityToken>>
    try {
      identity = await verifyAppleIdentityToken(parsed.data.identityToken, {
        audiences: APPLE_CLIENT_IDS,
        nonce: parsed.data.nonce,
        now: now(),
        keys: dependencies.keys,
      })
    } catch (error) {
      return unavailable('apple_keys', error)
    }
    if (!identity) return failed()

    // 2. Apple's refresh token, for the same Apple user and the same app (an authorization code is bound to the
    //    bundle id it was issued for).
    const signInConfig = appleConfigFor(config, identity.audience)
    let refreshToken: string
    try {
      const exchanged = await dependencies.appleClient(signInConfig).exchangeCode(parsed.data.authorizationCode)
      if (subjectOf(exchanged.idToken) !== identity.subject) return failed()
      refreshToken = exchanged.refreshToken
    } catch (error) {
      if (error instanceof AppleTokenError && error.refused) return failed()
      return unavailable('apple_token', error)
    }

    // 3. The Cognito user.
    let username: string
    try {
      const known = await dependencies.repository.findUsername(identity.subject)
      if (known && await accounts.isActive(known)) {
        username = known
      } else {
        if (!identity.email || !identity.emailVerified) return mobileError(403, 'sign_in_failed', APPLE_MESSAGES.emailMissing)
        const match = await accounts.findByEmail(identity.email)
        if (match.kind === 'conflict') return mobileError(409, 'account_exists', APPLE_MESSAGES.accountExists)
        username = match.kind === 'existing'
          ? match.username
          : await accounts.create({ email: identity.email, name: displayName(parsed.data.fullName) })
      }
      await dependencies.repository.save({
        subject: identity.subject,
        username,
        clientId: signInConfig.clientId,
        refreshTokenCiphertext: sealAppleToken(vaultKey, refreshToken),
      })
    } catch (error) {
      if (error instanceof AppleAccountConflict) return mobileError(409, 'account_exists', APPLE_MESSAGES.accountExists)
      return unavailable('account', error)
    }

    // 4. Cognito sign-in, answered with the one-time proof.
    let result: CognitoSignInResult
    try {
      const started = await cognito.startCustomAuth(username)
      result = await cognito.respondToCustomChallenge({
        username: started.username,
        session: started.session,
        answer: createAppleProof(config.proofKey, started.username, started.challenge, now()),
      })
    } catch (error) {
      // A disabled Cognito user, or a proof the Lambda refused.
      if (error instanceof CognitoApiError && error.code === 'NotAuthorizedException') return failed()
      return unavailable('cognito', error)
    }

    if (result.kind === 'software-token-mfa') {
      const key = dependencies.challengeKey()
      if (!key) return unavailable('mfa_challenge', new Error('key_missing'))
      return mobileJson({ next: 'mfa', challenge: sealSignInChallenge(key, { session: result.session, username: result.username }, now()) })
    }
    if (result.kind !== 'authenticated' || !result.authentication.refreshToken) {
      return unavailable('cognito', new Error('unexpected_result'))
    }
    return mobileTokensResponse({ ...result.authentication, refreshToken: result.authentication.refreshToken })
  }
}
