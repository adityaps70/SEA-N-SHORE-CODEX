import { checkSessionForAccessToken } from '@/features/account-security/session-runtime'
import { viewerCountryFromHeaders } from '@/features/account-security/request-context'
import { resolveProductionCognitoPrincipal } from '@/features/auth/aws-queries'
import {
  getProfileAccountStatus,
  provisionProfileForCognitoPrincipal,
  resolveProfileIdForCognitoSub,
  resolveProfileWithStatusForCognitoSub,
} from '@/features/auth/identity-repository'
import { createMobileAuth } from './auth'

/** Mobile app: the production bearer-token check, wired to the same Cognito, identity and session code as the web. */
export const verifyMobileRequest = createMobileAuth({
  resolvePrincipal: resolveProductionCognitoPrincipal,
  resolveProfileId: resolveProfileIdForCognitoSub,
  provisionProfileId: (principal, requestHeaders) => provisionProfileForCognitoPrincipal(principal, {
    signupCountry: viewerCountryFromHeaders(requestHeaders),
  }),
  getProfileAccountStatus,
  resolveProfileWithStatus: resolveProfileWithStatusForCognitoSub,
  checkSession: (accessToken, profileId, requestHeaders) => checkSessionForAccessToken(accessToken, profileId, requestHeaders),
})
