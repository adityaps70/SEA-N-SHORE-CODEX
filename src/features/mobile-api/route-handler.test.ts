import { describe, expect, it, vi } from 'vitest'
import { AwsAuthenticationRequiredError } from '@/features/auth/aws-queries'
import type { MobileVerification } from './auth'
import { mobileJson } from './http'
import { withMobileAuth } from './route-handler'

vi.mock('@/features/auth/aws-queries', () => {
  class AwsAuthenticationRequiredError extends Error {
    constructor() {
      super('Authentication required.')
      this.name = 'AwsAuthenticationRequiredError'
    }
  }
  return { AwsAuthenticationRequiredError }
})

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const signedIn: MobileVerification = { user: USER, sessionRevoked: false, tokenPresent: true }

function call(verification: MobileVerification, handler = vi.fn(async () => mobileJson({ ok: true }))) {
  const route = withMobileAuth(async () => verification, handler)
  return { response: route(new Request('https://seanshore.net/api/mobile/v1/me'), undefined), handler }
}

async function body(response: Response) {
  return response.json() as Promise<Record<string, unknown>>
}

describe('withMobileAuth', () => {
  it('runs the handler for a signed-in member and tags the response', async () => {
    const { response, handler } = call(signedIn)
    const result = await response

    expect(result.status).toBe(200)
    expect(await body(result)).toEqual({ ok: true })
    expect(result.headers.get('cache-control')).toBe('private, no-store')
    expect(result.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/)
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ user: USER }), undefined)
  })

  it('answers 401 auth_required without a token, and never runs the handler', async () => {
    const { response, handler } = call({ user: null, sessionRevoked: false, tokenPresent: false })
    const result = await response

    expect(result.status).toBe(401)
    expect(result.headers.get('www-authenticate')).toBe('Bearer')
    expect(await body(result)).toEqual({ error: { code: 'auth_required', message: 'Sign in to continue.' } })
    expect(handler).not.toHaveBeenCalled()
  })

  it('marks a refused token as invalid_token', async () => {
    const result = await call({ user: null, sessionRevoked: false, tokenPresent: true }).response

    expect(result.status).toBe(401)
    expect(result.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"')
  })

  it('answers 401 session_revoked for a device that was signed out', async () => {
    const result = await call({ user: null, sessionRevoked: true, sessionEndReason: 'signed_out', tokenPresent: true }).response

    expect(result.status).toBe(401)
    expect((await body(result)).error).toMatchObject({ code: 'session_revoked' })
  })

  it('maps a missing capability to 403 not_permitted, with neutral wording (no upgrade prompt)', async () => {
    const error = Object.assign(new Error('capability_required'), { name: 'CapabilityRequiredError' })
    const result = await call(signedIn, vi.fn(async () => { throw error })).response

    expect(result.status).toBe(403)
    const payload = (await body(result)).error as { code: string; message: string }
    expect(payload.code).toBe('not_permitted')
    expect(payload.message).not.toMatch(/upgrade|plan|pro|price|website/i)
  })

  it('maps a late authentication failure to 401', async () => {
    const result = await call(signedIn, vi.fn(async () => { throw new AwsAuthenticationRequiredError() })).response
    expect(result.status).toBe(401)
  })

  it('hides unexpected errors behind 500 server_error and logs without the token', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const result = await call(signedIn, vi.fn(async () => { throw new Error('boom') })).response

    expect(result.status).toBe(500)
    expect(await body(result)).toEqual({ error: { code: 'server_error', message: 'Something went wrong. Try again.' } })
    expect(log).toHaveBeenCalledWith('[mobile-api] unhandled error', expect.objectContaining({ path: '/api/mobile/v1/me', error: 'Error' }))
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Bearer|eyJ/)
    log.mockRestore()
  })
})

describe('withMobileAuth: recent sign-in for sensitive actions (Architecture, 13 Dec)', () => {
  const NOW = 1_765_000_000_000
  const bearer = (authTimeSeconds: number) =>
    `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ auth_time: authTimeSeconds, client_id: 'abcdefghijklmnopqrstuvwxyz' })).toString('base64url')}.c2lnbmF0dXJl`

  function sensitive(authTimeSeconds: number | null) {
    const handler = vi.fn(async () => mobileJson({ ok: true }))
    const route = withMobileAuth(async () => signedIn, handler, { recentSignIn: true, now: () => NOW })
    const headers: Record<string, string> = authTimeSeconds === null ? {} : { authorization: `Bearer ${bearer(authTimeSeconds)}` }
    return { response: route(new Request('https://seanshore.net/api/mobile/v1/me/email', { method: 'POST', headers }), undefined), handler }
  }

  it('runs when the member signed in within 10 minutes', async () => {
    const { response, handler } = sensitive(NOW / 1000 - 9 * 60)
    expect((await response).status).toBe(200)
    expect(handler).toHaveBeenCalled()
  })

  it('asks for a fresh sign-in after 10 minutes, however recently the tokens were refreshed', async () => {
    for (const authTime of [NOW / 1000 - 11 * 60, NOW / 1000 - 100 * 24 * 60 * 60, null]) {
      const { response, handler } = sensitive(authTime)
      const result = await response
      expect(result.status).toBe(403)
      expect(await body(result)).toEqual({ error: { code: 'recent_sign_in_required', message: 'For your security, sign in again to continue.' } })
      expect(handler).not.toHaveBeenCalled()
    }
  })

  it('leaves ordinary routes alone', async () => {
    const { response } = call(signedIn)
    expect((await response).status).toBe(200)
  })
})
