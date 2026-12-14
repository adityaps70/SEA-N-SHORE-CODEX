import { randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { CognitoApiError, type CognitoAuthenticationResult } from '@/lib/auth/cognito-api'
import { CognitoOAuthExchangeError } from '@/lib/auth/cognito-oauth'
import { createMobileAuthFlows, MOBILE_AUTH_MESSAGES, type MobileAuthFlowsApi } from './auth-flows'
import { sealSignInChallenge } from './sign-in-challenge'

// Placeholder tokens only: shaped like Cognito's (JWT access token, five-part JWE refresh token).
const ACCESS = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJwbGFjZWhvbGRlciJ9.c2lnbmF0dXJl'
const REFRESH = 'eyJjdHkiOiJKV1QifQ.cGxhY2Vob2xkZXI.aXY.Y2lwaGVy.dGFn'
const NEW_REFRESH = 'eyJjdHkiOiJKV1QifQ.bmV3.aXY.Y2lwaGVy.dGFn'
const NOW = Date.UTC(2026, 11, 13, 12, 0, 0)

type GoogleExchange = (input: { code: string; verifier: string; redirectUri: string }) => Promise<CognitoAuthenticationResult>

function setup(
  overrides: Partial<MobileAuthFlowsApi> = {},
  options: { configured?: boolean; key?: Buffer | null; google?: boolean; googleExchange?: GoogleExchange } = {},
) {
  const api: MobileAuthFlowsApi = {
    signIn: vi.fn(async () => ({ kind: 'authenticated' as const, authentication: { accessToken: ACCESS, idToken: 'id-token', refreshToken: REFRESH, expiresIn: 3600 } })),
    respondToSoftwareTokenMfa: vi.fn(async () => ({ accessToken: ACCESS, refreshToken: REFRESH, expiresIn: 3600 })),
    revokeToken: vi.fn(async () => undefined),
    ...overrides,
  }
  const key = options.key === undefined ? randomBytes(32) : options.key
  const exchangeRefreshToken = vi.fn(async () => ({ kind: 'renewed' as const, authentication: { accessToken: ACCESS, refreshToken: NEW_REFRESH, expiresIn: 3600 } }))
  const endDeviceSession = vi.fn(async () => undefined)
  const log = vi.fn()
  const googleExchange: GoogleExchange = options.googleExchange
    ?? vi.fn(async () => ({ accessToken: ACCESS, idToken: 'id-token', refreshToken: REFRESH, expiresIn: 3600 }))
  const flows = createMobileAuthFlows({
    api: () => (options.configured === false ? null : api),
    exchangeRefreshToken,
    googleExchange: () => (options.google === false ? null : googleExchange),
    challengeKey: () => key,
    endDeviceSession,
    now: () => NOW,
    log,
  })
  return { flows, api, key, exchangeRefreshToken, endDeviceSession, log, googleExchange }
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`https://seanshore.net/api/mobile/v1/auth/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

type Body = {
  tokens?: Record<string, unknown>
  error?: { code: string; message: string }
  next?: string
  challenge?: string
  signedOut?: boolean
}

async function json(response: Response) {
  return response.json() as Promise<Body>
}

describe('POST /api/mobile/v1/auth/sign-in', () => {
  it('returns the access and refresh tokens, never the ID token, and is never cached', async () => {
    const { flows, api } = setup()
    const response = await flows.signIn(post('sign-in', { email: ' Member@Example.com ', password: 'placeholder-password' }))

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await json(response)).toEqual({ tokens: { tokenType: 'Bearer', accessToken: ACCESS, refreshToken: REFRESH, expiresIn: 3600 } })
    expect(api.signIn).toHaveBeenCalledWith({ username: 'member@example.com', password: 'placeholder-password' })
  })

  it('gives the same answer for a wrong password and an unknown email', async () => {
    for (const code of ['NotAuthorizedException', 'UserNotFoundException']) {
      const { flows } = setup({ signIn: vi.fn(async () => { throw new CognitoApiError(code) }) })
      const response = await flows.signIn(post('sign-in', { email: 'member@example.com', password: 'wrong' }))
      expect(response.status).toBe(401)
      expect(await json(response)).toEqual({ error: { code: 'invalid_credentials', message: MOBILE_AUTH_MESSAGES.invalidCredentials } })
    }
  })

  it('names the next step for unconfirmed email, a required reset, and too many attempts', async () => {
    const cases: Array<[string, number, string]> = [
      ['UserNotConfirmedException', 403, 'email_not_confirmed'],
      ['PasswordResetRequiredException', 403, 'password_reset_required'],
      ['TooManyRequestsException', 429, 'too_many_attempts'],
    ]
    for (const [code, status, mobileCode] of cases) {
      const { flows } = setup({ signIn: vi.fn(async () => { throw new CognitoApiError(code) }) })
      const response = await flows.signIn(post('sign-in', { email: 'member@example.com', password: 'placeholder' }))
      expect(response.status).toBe(status)
      expect((await json(response)).error?.code).toBe(mobileCode)
    }
  })

  it('answers 503 temporarily_unavailable when Cognito cannot be reached, logging no email or password', async () => {
    const { flows, log } = setup({ signIn: vi.fn(async () => { throw new TypeError('fetch failed') }) })
    const response = await flows.signIn(post('sign-in', { email: 'member@example.com', password: 'placeholder-password' }))

    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('5')
    expect((await json(response)).error?.code).toBe('temporarily_unavailable')
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/member@example\.com|placeholder-password/)
  })

  it('hands back a sealed challenge when the member uses an authenticator app', async () => {
    const { flows } = setup({ signIn: vi.fn(async () => ({ kind: 'software-token-mfa' as const, session: 'cognito-session', username: 'member@example.com' })) })
    const response = await flows.signIn(post('sign-in', { email: 'member@example.com', password: 'placeholder' }))
    const body = await json(response)

    expect(response.status).toBe(200)
    expect(body.next).toBe('mfa')
    expect(body.challenge).toMatch(/^m1\./)
    expect(body.challenge ?? "").not.toContain('cognito-session')
    expect(body).not.toHaveProperty('tokens')
  })

  it('fails closed on the authenticator step when the server key is missing', async () => {
    const { flows } = setup({ signIn: vi.fn(async () => ({ kind: 'software-token-mfa' as const, session: 's', username: 'u' })) }, { key: null })
    const response = await flows.signIn(post('sign-in', { email: 'member@example.com', password: 'placeholder' }))
    expect(response.status).toBe(503)
  })

  it('sends accounts that must set a first password to the website', async () => {
    const { flows } = setup({ signIn: vi.fn(async () => ({ kind: 'new-password-required' as const, session: 's', username: 'u' })) })
    const response = await flows.signIn(post('sign-in', { email: 'member@example.com', password: 'placeholder' }))
    expect(response.status).toBe(403)
    expect((await json(response)).error?.code).toBe('password_change_required')
  })

  it('refuses requests that are not small JSON with an email and password, without calling Cognito', async () => {
    const { flows, api } = setup()
    expect((await flows.signIn(post('sign-in', { email: 'not-an-email', password: 'x' }))).status).toBe(400)
    expect((await flows.signIn(post('sign-in', '{not json'))).status).toBe(400)
    expect((await flows.signIn(post('sign-in', { email: 'member@example.com', password: 'x' }, { 'content-type': 'text/plain' }))).status).toBe(415)
    expect((await flows.signIn(post('sign-in', { email: 'member@example.com', password: 'x'.repeat(20_000) }))).status).toBe(413)
    expect(api.signIn).not.toHaveBeenCalled()
  })

  it('answers 503 not_available until the app client is configured', async () => {
    const { flows } = setup({}, { configured: false })
    const response = await flows.signIn(post('sign-in', { email: 'member@example.com', password: 'placeholder' }))
    expect(response.status).toBe(503)
    expect((await json(response)).error?.code).toBe('not_available')
  })
})

describe('POST /api/mobile/v1/auth/google', () => {
  const CODE = '3f2b8c1e-0d4a-4c55-9a77-1b2c3d4e5f60'
  const VERIFIER = 'Vb9c2Fj4kLm8NpQrStUvWxYz0123456789-._~abcdEF'

  it('exchanges the code and verifier and answers with the same tokens as a password sign-in', async () => {
    const { flows, googleExchange } = setup()
    const response = await flows.google(post('google', { code: CODE, codeVerifier: VERIFIER }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(googleExchange).toHaveBeenCalledWith({ code: CODE, verifier: VERIFIER, redirectUri: 'net.seanshore.app://auth/callback' })
    const body = await json(response)
    expect(body.tokens).toEqual({ tokenType: 'Bearer', accessToken: ACCESS, refreshToken: REFRESH, expiresIn: 3600 })
    expect(JSON.stringify(body)).not.toContain('id-token')
  })

  it('repeats the staff test build’s redirect in the exchange, and refuses any other redirect', async () => {
    const { flows, googleExchange } = setup()
    const preview = await flows.google(post('google', { code: CODE, codeVerifier: VERIFIER, redirectUri: 'net.seanshore.app.preview://auth/callback' }))
    expect(preview.status).toBe(200)
    expect(googleExchange).toHaveBeenCalledWith({ code: CODE, verifier: VERIFIER, redirectUri: 'net.seanshore.app.preview://auth/callback' })

    for (const redirectUri of ['https://evil.example/cb', 'net.seanshore.app://auth/callback/x', 'other.app://auth/callback', '']) {
      const response = await flows.google(post('google', { code: CODE, codeVerifier: VERIFIER, redirectUri }))
      expect(response.status, redirectUri).toBe(400)
    }
    expect(googleExchange).toHaveBeenCalledTimes(1)
  })

  it('answers sign_in_failed for a code Cognito turns down, and keeps retrying for anything else', async () => {
    const refused = setup({}, { googleExchange: vi.fn(async (): Promise<CognitoAuthenticationResult> => { throw new CognitoOAuthExchangeError(true) }) })
    const refusedResponse = await refused.flows.google(post('google', { code: CODE, codeVerifier: VERIFIER }))
    expect(refusedResponse.status).toBe(401)
    expect((await json(refusedResponse)).error).toEqual({ code: 'sign_in_failed', message: MOBILE_AUTH_MESSAGES.googleFailed })

    const down = setup({}, { googleExchange: vi.fn(async (): Promise<CognitoAuthenticationResult> => { throw new CognitoOAuthExchangeError(false) }) })
    const downResponse = await down.flows.google(post('google', { code: CODE, codeVerifier: VERIFIER }))
    expect(downResponse.status).toBe(503)
    expect((await json(downResponse)).error?.code).toBe('temporarily_unavailable')
    expect(JSON.stringify(down.log.mock.calls)).not.toContain(CODE)
    expect(JSON.stringify(down.log.mock.calls)).not.toContain(VERIFIER)
  })

  it('refuses a malformed code or verifier without calling Cognito', async () => {
    const { flows, googleExchange } = setup()
    for (const body of [
      {},
      { code: CODE },
      { code: CODE, codeVerifier: 'too-short' },
      { code: 'not a code', codeVerifier: VERIFIER },
      { code: CODE, codeVerifier: `${VERIFIER}!` },
    ]) {
      const response = await flows.google(post('google', body))
      expect(response.status).toBe(400)
    }
    expect(googleExchange).not.toHaveBeenCalled()
  })

  it('answers not_available when the server has no Google sign-in for the app', async () => {
    for (const options of [{ google: false }, { configured: false }]) {
      const { flows, googleExchange } = setup({}, options)
      const response = await flows.google(post('google', { code: CODE, codeVerifier: VERIFIER }))
      expect(response.status).toBe(503)
      expect((await json(response)).error?.code).toBe('not_available')
      expect(googleExchange).not.toHaveBeenCalled()
    }
  })

  it('treats an exchange without a refresh token as a temporary failure', async () => {
    const { flows } = setup({}, { googleExchange: vi.fn(async () => ({ accessToken: ACCESS, expiresIn: 3600 })) })
    const response = await flows.google(post('google', { code: CODE, codeVerifier: VERIFIER }))
    expect(response.status).toBe(503)
  })
})

describe('POST /api/mobile/v1/auth/mfa', () => {
  function challengeFor(key: Buffer | null, issuedAt = NOW) {
    if (!key) throw new Error("test key missing")
    return sealSignInChallenge(key, { session: 'cognito-session', username: 'member@example.com' }, issuedAt)
  }

  it('finishes the sign-in with the code, for the member the challenge names', async () => {
    const { flows, api, key } = setup()
    const response = await flows.confirmMfa(post('mfa', { challenge: challengeFor(key), code: '123 456' }))

    expect(response.status).toBe(200)
    expect((await json(response)).tokens?.refreshToken).toBe(REFRESH)
    expect(api.respondToSoftwareTokenMfa).toHaveBeenCalledWith({ session: 'cognito-session', username: 'member@example.com', code: '123456' })
  })

  it('asks again for a wrong code, and starts over for an expired or foreign challenge', async () => {
    const wrong = setup({ respondToSoftwareTokenMfa: vi.fn(async () => { throw new CognitoApiError('CodeMismatchException') }) })
    const wrongResponse = await wrong.flows.confirmMfa(post('mfa', { challenge: challengeFor(wrong.key), code: '123456' }))
    expect(wrongResponse.status).toBe(400)
    expect((await json(wrongResponse)).error?.code).toBe('mfa_code_invalid')

    const expired = setup()
    const old = challengeFor(expired.key, NOW - 4 * 60 * 1000)
    expect((await json(await expired.flows.confirmMfa(post('mfa', { challenge: old, code: '123456' })))).error?.code).toBe('challenge_expired')
    expect((await json(await expired.flows.confirmMfa(post('mfa', { challenge: challengeFor(randomBytes(32)), code: '123456' })))).error?.code).toBe('challenge_expired')
    expect(expired.api.respondToSoftwareTokenMfa).not.toHaveBeenCalled()

    const used = setup({ respondToSoftwareTokenMfa: vi.fn(async () => { throw new CognitoApiError('NotAuthorizedException') }) })
    expect((await used.flows.confirmMfa(post('mfa', { challenge: challengeFor(used.key), code: '123456' }))).status).toBe(401)
  })

  it('refuses a code that is not six digits without calling Cognito', async () => {
    const { flows, api, key } = setup()
    expect((await flows.confirmMfa(post('mfa', { challenge: challengeFor(key), code: '12ab56' }))).status).toBe(400)
    expect(api.respondToSoftwareTokenMfa).not.toHaveBeenCalled()
  })
})

describe('POST /api/mobile/v1/auth/refresh', () => {
  it('returns the renewed tokens from the shared exchange (rotation included)', async () => {
    const { flows, exchangeRefreshToken } = setup()
    const response = await flows.refresh(post('refresh', { refreshToken: REFRESH }))

    expect(response.status).toBe(200)
    expect((await json(response)).tokens).toEqual({ tokenType: 'Bearer', accessToken: ACCESS, refreshToken: NEW_REFRESH, expiresIn: 3600 })
    expect(exchangeRefreshToken).toHaveBeenCalledWith(REFRESH)
  })

  it('ends the sign-in for a refused or reused token, and for anything not shaped like a refresh token', async () => {
    for (const reason of ['refused', 'reused'] as const) {
      const { flows, exchangeRefreshToken } = setup()
      exchangeRefreshToken.mockResolvedValueOnce({ kind: 'ended', reason } as never)
      const response = await flows.refresh(post('refresh', { refreshToken: REFRESH }))
      expect(response.status).toBe(401)
      expect((await json(response)).error?.code).toBe('session_ended')
    }
    const { flows, exchangeRefreshToken } = setup()
    expect((await flows.refresh(post('refresh', { refreshToken: 'not a token' }))).status).toBe(401)
    expect(exchangeRefreshToken).not.toHaveBeenCalled()
  })

  it('keeps the member signed in (503, retry) when the exchange fails for any other reason', async () => {
    const { flows, exchangeRefreshToken } = setup()
    exchangeRefreshToken.mockRejectedValueOnce(new TypeError('fetch failed'))
    const response = await flows.refresh(post('refresh', { refreshToken: REFRESH }))
    expect(response.status).toBe(503)
    expect((await json(response)).error?.code).toBe('temporarily_unavailable')
  })
})

describe('POST /api/mobile/v1/auth/sign-out', () => {
  it('signs out this device’s session and revokes its refresh token', async () => {
    const { flows, api, endDeviceSession } = setup()
    const request = post('sign-out', { refreshToken: REFRESH }, { authorization: `Bearer ${ACCESS}` })
    const response = await flows.signOut(request)

    expect(response.status).toBe(200)
    expect(await json(response)).toEqual({ signedOut: true })
    expect(endDeviceSession).toHaveBeenCalledWith(request)
    expect(api.revokeToken).toHaveBeenCalledWith(REFRESH)
  })

  it('always answers signedOut, even when Cognito or the session update fails or the body is unusable', async () => {
    const { flows, endDeviceSession } = setup({ revokeToken: vi.fn(async () => { throw new CognitoApiError('UnsupportedTokenTypeException') }) })
    endDeviceSession.mockRejectedValueOnce(new Error('db down'))
    expect((await flows.signOut(post('sign-out', { refreshToken: REFRESH }))).status).toBe(200)
    expect((await flows.signOut(post('sign-out', 'nonsense'))).status).toBe(200)
  })
})
