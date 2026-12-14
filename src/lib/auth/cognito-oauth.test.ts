import { describe, expect, it, vi } from 'vitest'
import {
  CognitoOAuthExchangeError,
  createCognitoLogoutUrl,
  createCognitoOAuth,
  exchangeCognitoAuthorizationCode,
  verifyOAuthState,
} from './cognito-oauth'

describe('Cognito Google OAuth with PKCE', () => {
  const config = {
    domain: 'sea-n-shore-staging.auth.ap-south-1.amazoncognito.com',
    clientId: 'client123456789',
    siteUrl: 'https://d3prih0q6jofyr.cloudfront.net',
  }

  it('builds a Google authorize URL with state and S256 PKCE', () => {
    let call = 0
    const oauth = createCognitoOAuth(config, {
      randomBytes: (size) => {
        call += 1
        return Buffer.alloc(size, call)
      },
    })
    const request = oauth.createAuthorizationRequest()

    const url = new URL(request.url)
    expect(url.origin).toBe('https://sea-n-shore-staging.auth.ap-south-1.amazoncognito.com')
    expect(url.pathname).toBe('/oauth2/authorize')
    expect(url.searchParams.get('identity_provider')).toBe('Google')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('client_id')).toBe(config.clientId)
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://d3prih0q6jofyr.cloudfront.net/auth/google/callback',
    )
    expect(url.searchParams.get('scope')).toBe('openid email profile aws.cognito.signin.user.admin')
    expect(url.searchParams.get('prompt')).toBe('select_account')
    expect(url.searchParams.get('state')).toBe(request.state)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('code_challenge')).toBeTruthy()
    expect(request.verifier).not.toBe(request.state)
  })

  it('builds a Cognito browser logout URL that returns to Sea N Shore', () => {
    const url = new URL(createCognitoLogoutUrl(config))
    expect(url.origin).toBe('https://sea-n-shore-staging.auth.ap-south-1.amazoncognito.com')
    expect(url.pathname).toBe('/logout')
    expect(url.searchParams.get('client_id')).toBe(config.clientId)
    expect(url.searchParams.get('logout_uri')).toBe('https://d3prih0q6jofyr.cloudfront.net')
  })

  it('exchanges an authorization code without requiring a client secret', async () => {
    const transport = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = new URLSearchParams(String(init?.body))
      expect(body.get('grant_type')).toBe('authorization_code')
      expect(body.get('client_id')).toBe(config.clientId)
      expect(body.get('client_secret')).toBeNull()
      expect(body.get('code')).toBe('authorization-code')
      expect(body.get('code_verifier')).toBe('pkce-verifier')
      expect(body.get('redirect_uri')).toBe(
        'https://d3prih0q6jofyr.cloudfront.net/auth/google/callback',
      )
      return new Response(JSON.stringify({
        access_token: 'access-token',
        id_token: 'id-token',
        refresh_token: 'refresh-token',
        expires_in: 3600,
        token_type: 'Bearer',
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })

    const oauth = createCognitoOAuth(config, { transport })
    await expect(oauth.exchangeCode({
      code: 'authorization-code',
      verifier: 'pkce-verifier',
    })).resolves.toEqual({
      accessToken: 'access-token',
      idToken: 'id-token',
      refreshToken: 'refresh-token',
      expiresIn: 3600,
    })
  })

  it('compares OAuth state exactly and rejects malformed values', () => {
    expect(verifyOAuthState('state-value', 'state-value')).toBe(true)
    expect(verifyOAuthState('state-value', 'state-value2')).toBe(false)
    expect(verifyOAuthState('', '')).toBe(false)
  })

  it('returns a safe OAuth error without echoing codes or token responses', async () => {
    const transport = vi.fn(async () => new Response(JSON.stringify({
      error: 'invalid_grant',
      error_description: 'authorization-code-is-secret',
    }), { status: 400 }))

    const oauth = createCognitoOAuth(config, { transport })
    await expect(oauth.exchangeCode({
      code: 'authorization-code-is-secret',
      verifier: 'verifier-is-secret',
    })).rejects.toThrow('Cognito OAuth exchange failed.')
  })

  it('marks a code Cognito turned down as refused, and a failure to reach Cognito as not refused', async () => {
    const input = {
      domain: config.domain,
      clientId: 'mobileclient1234',
      redirectUri: 'net.seanshore.app://auth/callback',
      code: 'authorization-code',
      verifier: 'pkce-verifier',
    }
    const refused = await exchangeCognitoAuthorizationCode(input, vi.fn(async () => new Response(
      JSON.stringify({ error: 'invalid_grant' }), { status: 400 },
    ))).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(CognitoOAuthExchangeError)
    expect((refused as CognitoOAuthExchangeError).refused).toBe(true)

    for (const transport of [
      vi.fn(async () => { throw new TypeError('fetch failed') }),
      vi.fn(async () => new Response('<html>busy</html>', { status: 503 })),
      vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_client' }), { status: 400 })),
    ]) {
      const error = await exchangeCognitoAuthorizationCode(input, transport).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(CognitoOAuthExchangeError)
      expect((error as CognitoOAuthExchangeError).refused).toBe(false)
    }
  })

  it('sends the redirect it is given (the app’s own), for the app’s client', async () => {
    const transport = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = new URLSearchParams(String(init?.body))
      expect(body.get('client_id')).toBe('mobileclient1234')
      expect(body.get('redirect_uri')).toBe('net.seanshore.app://auth/callback')
      return new Response(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }), { status: 200 })
    })
    await expect(exchangeCognitoAuthorizationCode({
      domain: config.domain,
      clientId: 'mobileclient1234',
      redirectUri: 'net.seanshore.app://auth/callback',
      code: 'authorization-code',
      verifier: 'pkce-verifier',
    }, transport)).resolves.toEqual({ accessToken: 'a', refreshToken: 'r', expiresIn: 3600 })
    expect(String(transport.mock.calls[0]?.[0])).toBe(`https://${config.domain}/oauth2/token`)
  })
})
