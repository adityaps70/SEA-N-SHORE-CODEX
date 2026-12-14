import { createHash, randomBytes as nodeRandomBytes, timingSafeEqual } from 'node:crypto'
import type { CognitoAuthenticationResult } from './cognito-api'

type OAuthConfig = {
  domain: string
  clientId: string
  siteUrl: string
}

type OAuthDependencies = {
  transport?: typeof fetch
  randomBytes?: (size: number) => Buffer
}

function base64Url(value: Buffer) {
  return value.toString('base64url')
}

function normalizedDomain(domain: string) {
  return domain.replace(/^https?:\/\//i, '').replace(/\/+$/g, '')
}

function callbackUrl(siteUrl: string) {
  return `${siteUrl.replace(/\/+$/g, '')}/auth/google/callback`
}

export function createCognitoLogoutUrl(config: OAuthConfig) {
  const domain = normalizedDomain(config.domain)
  const url = new URL(`https://${domain}/logout`)
  url.searchParams.set('client_id', config.clientId)
  url.searchParams.set('logout_uri', config.siteUrl.replace(/\/+$/g, ''))
  return url.toString()
}

export function verifyOAuthState(expected: string | null | undefined, actual: string | null | undefined) {
  if (!expected || !actual) return false
  const expectedBuffer = Buffer.from(expected)
  const actualBuffer = Buffer.from(actual)
  if (expectedBuffer.length !== actualBuffer.length) return false
  return timingSafeEqual(expectedBuffer, actualBuffer)
}

export function createCognitoOAuth(
  config: OAuthConfig,
  dependencies: OAuthDependencies = {},
) {
  const transport = dependencies.transport ?? fetch
  const random = dependencies.randomBytes ?? nodeRandomBytes
  const domain = normalizedDomain(config.domain)
  const redirectUri = callbackUrl(config.siteUrl)

  return {
    createAuthorizationRequest() {
      const state = base64Url(random(32))
      const verifier = base64Url(random(48))
      const challenge = createHash('sha256').update(verifier).digest('base64url')
      const url = new URL(`https://${domain}/oauth2/authorize`)
      url.searchParams.set('identity_provider', 'Google')
      url.searchParams.set('response_type', 'code')
      url.searchParams.set('client_id', config.clientId)
      url.searchParams.set('redirect_uri', redirectUri)
      url.searchParams.set('scope', 'openid email profile aws.cognito.signin.user.admin')
      url.searchParams.set('prompt', 'select_account')
      url.searchParams.set('state', state)
      url.searchParams.set('code_challenge_method', 'S256')
      url.searchParams.set('code_challenge', challenge)

      return {
        url: url.toString(),
        state,
        verifier,
      }
    },

    async exchangeCode(input: {
      code: string
      verifier: string
    }): Promise<CognitoAuthenticationResult> {
      return exchangeCognitoAuthorizationCode(
        { domain, clientId: config.clientId, redirectUri, code: input.code, verifier: input.verifier },
        transport,
      )
    },
  }
}

/**
 * A failed code exchange. `refused` is true when Cognito answered and turned the code down (used, expired, or a wrong
 * verifier or redirect: OAuth's `invalid_grant`); false when Cognito could not be reached or answered something else.
 * The message never carries the code, the verifier or Cognito's answer.
 */
export class CognitoOAuthExchangeError extends Error {
  constructor(readonly refused: boolean) {
    super('Cognito OAuth exchange failed.')
    this.name = 'CognitoOAuthExchangeError'
  }
}

/** Exchanges an authorization code (PKCE, no client secret) at the pool's /oauth2/token for this client and redirect. */
export async function exchangeCognitoAuthorizationCode(
  input: { domain: string; clientId: string; redirectUri: string; code: string; verifier: string },
  transport: typeof fetch = fetch,
): Promise<CognitoAuthenticationResult> {
  let response: Response
  try {
    response = await transport(`https://${normalizedDomain(input.domain)}/oauth2/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: input.clientId,
        code: input.code,
        redirect_uri: input.redirectUri,
        code_verifier: input.verifier,
      }).toString(),
    })
  } catch {
    throw new CognitoOAuthExchangeError(false)
  }

  let payload: {
    access_token?: unknown
    id_token?: unknown
    refresh_token?: unknown
    expires_in?: unknown
    error?: unknown
  } = {}
  try {
    payload = await response.json()
  } catch {
    throw new CognitoOAuthExchangeError(false)
  }

  if (!response.ok) {
    throw new CognitoOAuthExchangeError(response.status === 400 && payload.error === 'invalid_grant')
  }
  if (typeof payload.access_token !== 'string' || typeof payload.expires_in !== 'number') {
    throw new CognitoOAuthExchangeError(false)
  }

  return {
    accessToken: payload.access_token,
    ...(typeof payload.id_token === 'string' ? { idToken: payload.id_token } : {}),
    ...(typeof payload.refresh_token === 'string'
      ? { refreshToken: payload.refresh_token }
      : {}),
    expiresIn: payload.expires_in,
  }
}
