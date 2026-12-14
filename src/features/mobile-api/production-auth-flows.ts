import { createCognitoApi } from '@/lib/auth/cognito-api'
import { exchangeCognitoAuthorizationCode } from '@/lib/auth/cognito-oauth'
import { createRefreshExchange } from '@/lib/auth/cognito-session'
import { createRefreshSingleFlight } from '@/lib/auth/refresh-single-flight'
import { query } from '@/lib/db/client'
import { getCognitoEnvironment } from '@/lib/env'
import { emitMetric } from '@/lib/observability/emf'
import { accountSecurityKey } from '@/features/account-security/keys'
import { createRefreshRenewalStore } from '@/features/account-security/refresh-renewals'
import { createRefreshTokenLedger } from '@/features/account-security/refresh-token-ledger'
import { APP_SESSION_IDLE_DAYS } from '@/features/account-security/session-repository'
import { checkSessionForAccessToken, sessionControls } from '@/features/account-security/session-runtime'
import { readBearerToken } from './auth'
import { createMobileAuthFlows } from './auth-flows'
import { mobileSignInConfig } from './config'
import { mobileCognitoClientId } from './mobile-client'
import { verifyMobileRequest } from './production-auth'

/**
 * Mobile app: the production sign-in flows, on the pool's "mobile" app client (mobile-client.ts). The refresh ledger
 * and the shared single renewal are the website's own tables and keys (refresh-token-ledger, refresh-renewals): one
 * record of every sign-in, whichever client it came from.
 */
let cached: { clientId: string; api: ReturnType<typeof createCognitoApi> } | null = null

/** The Cognito API on the app's own client, or null until AWS_COGNITO_MOBILE_CLIENT_ID is set. */
export function mobileCognitoApi() {
  const clientId = mobileCognitoClientId()
  if (!clientId) return null
  if (cached?.clientId !== clientId) {
    cached = { clientId, api: createCognitoApi({ region: getCognitoEnvironment().AWS_COGNITO_REGION, clientId }) }
  }
  return cached.api
}

const exchangeRefreshToken = createRefreshExchange({
  api: {
    refresh: async (refreshToken) => {
      const api = mobileCognitoApi()
      if (!api) throw new Error('mobile_client_missing')
      return api.refresh(refreshToken)
    },
  },
  // App sign-ins last up to 180 days unused, so their retired refresh tokens are kept as long (reuse detection).
  ledger: createRefreshTokenLedger({
    query: (text, values) => query(text, values),
    recoveryKey: accountSecurityKey('refresh-recovery'),
    retentionDays: APP_SESSION_IDLE_DAYS,
  }),
  renew: createRefreshSingleFlight({
    shared: createRefreshRenewalStore({ query: (text, values) => query(text, values), key: accountSecurityKey('refresh-renewal') }),
  }),
  // The same counts as the website's (SeaNShore/App, Area=auth), with Client=app so the two can be told apart.
  onRefreshReuse: (source) => emitMetric({ dimensions: { Area: 'auth', Source: source, Client: 'app' }, metrics: { RefreshTokenReuse: { value: 1 } } }),
  onRefreshRecovered: () => {
    emitMetric({ dimensions: { Area: 'auth', Client: 'app' }, metrics: { RefreshTokenRecovered: { value: 1 } } })
    console.info('[auth_refresh_recovered]', { action: 'renewed', client: 'app' })
  },
})

/** Signs out this device's session row (Settings › Account lists it as signed out). Never throws. */
async function endDeviceSession(request: Request) {
  try {
    const accessToken = readBearerToken(request.headers)
    if (!accessToken) return
    const verification = await verifyMobileRequest(request)
    if (!verification.user) return
    const check = await checkSessionForAccessToken(accessToken, verification.user.id, request.headers)
    if (check.status === 'active') await sessionControls.signOutSession(verification.user.id, check.sessionId, 'signed_out')
  } catch {
    // Signing out must always finish; the refresh token is still revoked.
  }
}

/** The app's Google code exchange, on the settings GET /config hands the app (null there means null here). */
function googleExchange() {
  const google = mobileSignInConfig().google
  if (!google) return null
  return (input: { code: string; verifier: string; redirectUri: string }) => exchangeCognitoAuthorizationCode({
    domain: google.domain,
    clientId: google.clientId,
    redirectUri: input.redirectUri,
    code: input.code,
    verifier: input.verifier,
  })
}

export const mobileAuthFlows = createMobileAuthFlows({
  api: mobileCognitoApi,
  exchangeRefreshToken,
  googleExchange,
  challengeKey: () => accountSecurityKey('mobile-sign-in-challenge'),
  endDeviceSession,
})
