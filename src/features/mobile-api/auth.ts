import type { CognitoPrincipal } from '@/lib/auth/cognito-api'
import type { SessionEndReason } from '@/features/account-security/session-guard'
import { createAwsAuthQueries, type AwsVerification } from '@/features/auth/aws-queries'

/**
 * Mobile app (API v1): sign-in for requests from the native Sea N Shore app.
 *
 * The app sends the member's Cognito access token as `Authorization: Bearer <token>` instead of the web's httpOnly
 * cookie. Everything after reading the token is the web's own path (createAwsAuthQueries): Cognito vouches for the
 * token, the member's profile is resolved (or created on first sign-in), suspended and deletion-requested accounts are
 * refused, and a device signed out from Settings › Account is refused (the session guard, keyed on the token's
 * origin_jti). Nothing here reads cookies, so a web session can never authenticate a mobile route by accident.
 */

/** Cognito access tokens are about 1 KB; anything far larger is not one. */
export const BEARER_TOKEN_MAX_LENGTH = 8192
const BEARER = /^Bearer +(\S+)$/i
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

/** The bearer token in the Authorization header, or null when there is none or it is not shaped like a JWT. */
export function readBearerToken(headers: Headers): string | null {
  const value = headers.get('authorization')?.trim()
  if (!value) return null
  const token = BEARER.exec(value)?.[1]
  if (!token || token.length > BEARER_TOKEN_MAX_LENGTH || !JWT_SHAPE.test(token)) return null
  return token
}

type AccountStatus = 'active' | 'restricted' | 'suspended' | 'deletion_requested'
type SessionCheck = { status: 'active' | 'untracked' } | { status: 'revoked'; reason?: SessionEndReason }

export type MobileAuthDependencies = {
  /** Cognito GetUser for the token (cached briefly); null when Cognito refuses it. */
  resolvePrincipal: (accessToken: string) => Promise<CognitoPrincipal | null>
  resolveProfileId: (sub: string) => Promise<string | null>
  provisionProfileId: (principal: CognitoPrincipal, requestHeaders: Headers) => Promise<string>
  getProfileAccountStatus: (profileId: string) => Promise<AccountStatus | null>
  resolveProfileWithStatus?: (sub: string) => Promise<{ profileId: string; accountStatus: AccountStatus | null } | null>
  checkSession: (accessToken: string, profileId: string, requestHeaders: Headers) => Promise<SessionCheck>
}

export type MobileVerification = AwsVerification & {
  /** False when the request carried no usable bearer token at all (as opposed to one Cognito refused). */
  tokenPresent: boolean
}

export function createMobileAuth(dependencies: MobileAuthDependencies) {
  return async function verifyMobileRequest(request: Request): Promise<MobileVerification> {
    const accessToken = readBearerToken(request.headers)
    if (!accessToken) return { user: null, sessionRevoked: false, tokenPresent: false }

    // One instance per request: the token is this request's, so nothing may be cached across requests.
    const queries = createAwsAuthQueries({
      getPrincipal: () => dependencies.resolvePrincipal(accessToken),
      resolveProfileId: dependencies.resolveProfileId,
      provisionProfileId: (principal) => dependencies.provisionProfileId(principal, request.headers),
      getProfileAccountStatus: dependencies.getProfileAccountStatus,
      resolveProfileWithStatus: dependencies.resolveProfileWithStatus,
      checkSession: (profileId) => dependencies.checkSession(accessToken, profileId, request.headers),
    })
    return { ...(await queries.getAwsVerification()), tokenPresent: true }
  }
}
