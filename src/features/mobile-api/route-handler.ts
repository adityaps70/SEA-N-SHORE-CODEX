import { randomUUID } from 'node:crypto'
import { AwsAuthenticationRequiredError, type AwsVerifiedUser } from '@/features/auth/aws-queries'
import { decodeAccessTokenClaims } from '@/lib/auth/access-token-claims'
import { readBearerToken, type MobileVerification } from './auth'
import { mobileError } from './http'

export type MobileRouteContext = {
  request: Request
  user: AwsVerifiedUser
  requestId: string
}

type VerifyMobileRequest = (request: Request) => Promise<MobileVerification>

/**
 * Mobile app (Architecture's condition for the 180-day app sign-in, 13 Dec): billing, two-step (MFA) and email changes
 * need a sign-in this recent. Refreshing tokens does not count: the access token's auth_time stays at the moment the
 * member last entered their password (or used Google or Apple).
 */
export const RECENT_SIGN_IN_MS = 10 * 60 * 1000

export type MobileRouteOptions = {
  /** Billing, two-step and email changes: refuse with 403 recent_sign_in_required unless signed in this recently. */
  recentSignIn?: boolean
  now?: () => number
}

/** True when the (already verified) bearer token's sign-in happened within RECENT_SIGN_IN_MS. */
export function signedInRecently(request: Request, now: number) {
  const token = readBearerToken(request.headers)
  const authTime = token ? decodeAccessTokenClaims(token).authTime : null
  if (!authTime) return false
  const age = now - authTime * 1000
  return age >= -60_000 && age <= RECENT_SIGN_IN_MS
}

/**
 * Mobile app (API v1): wraps a route so it runs only for a signed-in, active member on a device that was not signed
 * out, identified by the bearer token. Errors become the mobile JSON shape:
 * - no token: 401 auth_required; a token Cognito refused or an inactive account: 401 auth_required (invalid_token);
 * - a device signed out from Settings › Account (or idle, or refresh-token reuse): 401 session_revoked;
 * - a missing capability (requireCapability): 403 not_permitted;
 * - with `recentSignIn`, a sign-in older than 10 minutes: 403 recent_sign_in_required (the app asks for the password);
 * - anything else: 500 server_error, logged with the request id and the error's name and message (never the token or the request body).
 *
 * `verify` is injected so tests run without Cognito or the database; production routes pass verifyMobileRequest.
 */
export function withMobileAuth<RouteParams = unknown>(
  verify: VerifyMobileRequest,
  handler: (context: MobileRouteContext, routeParams: RouteParams) => Promise<Response>,
  options: MobileRouteOptions = {},
) {
  return async function mobileRoute(request: Request, routeParams: RouteParams): Promise<Response> {
    const requestId = randomUUID()
    const withRequestId = (response: Response) => {
      response.headers.set('X-Request-Id', requestId)
      return response
    }

    try {
      const verification = await verify(request)
      if (!verification.user) {
        if (verification.sessionRevoked) {
          return withRequestId(mobileError(401, 'session_revoked', 'You were signed out on this device. Sign in again.', {
            'WWW-Authenticate': 'Bearer error="invalid_token"',
          }))
        }
        return withRequestId(mobileError(401, 'auth_required', 'Sign in to continue.', {
          'WWW-Authenticate': verification.tokenPresent ? 'Bearer error="invalid_token"' : 'Bearer',
        }))
      }

      if (options.recentSignIn && !signedInRecently(request, (options.now ?? Date.now)())) {
        return withRequestId(mobileError(403, 'recent_sign_in_required', 'For your security, sign in again to continue.'))
      }

      return withRequestId(await handler({ request, user: verification.user, requestId }, routeParams))
    } catch (error) {
      if (error instanceof AwsAuthenticationRequiredError) {
        return withRequestId(mobileError(401, 'auth_required', 'Sign in to continue.', { 'WWW-Authenticate': 'Bearer' }))
      }
      // By name, so this module does not pull the access repository (and the database client) into every route test.
      if (error instanceof Error && error.name === 'CapabilityRequiredError') {
        return withRequestId(mobileError(403, 'not_permitted', 'This isn’t available for your account.'))
      }
      console.error('[mobile-api] unhandled error', {
        requestId,
        method: request.method,
        path: new URL(request.url).pathname,
        error: error instanceof Error ? error.name : 'unknown',
        detail: error instanceof Error ? error.message.slice(0, 200) : undefined,
      })
      return withRequestId(mobileError(500, 'server_error', 'Something went wrong. Try again.'))
    }
  }
}
