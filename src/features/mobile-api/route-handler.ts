import { randomUUID } from 'node:crypto'
import { AwsAuthenticationRequiredError, type AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { MobileVerification } from './auth'
import { mobileError } from './http'

export type MobileRouteContext = {
  request: Request
  user: AwsVerifiedUser
  requestId: string
}

type VerifyMobileRequest = (request: Request) => Promise<MobileVerification>

/**
 * Mobile app (API v1): wraps a route so it runs only for a signed-in, active member on a device that was not signed
 * out, identified by the bearer token. Errors become the mobile JSON shape:
 * - no token: 401 auth_required; a token Cognito refused or an inactive account: 401 auth_required (invalid_token);
 * - a device signed out from Settings › Account (or idle, or refresh-token reuse): 401 session_revoked;
 * - a missing capability (requireCapability): 403 not_permitted;
 * - anything else: 500 server_error, logged with the request id and the error's name and message (never the token or the request body).
 *
 * `verify` is injected so tests run without Cognito or the database; production routes pass verifyMobileRequest.
 */
export function withMobileAuth<RouteParams = unknown>(
  verify: VerifyMobileRequest,
  handler: (context: MobileRouteContext, routeParams: RouteParams) => Promise<Response>,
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
