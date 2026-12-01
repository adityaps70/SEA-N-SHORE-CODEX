'use server'

import { cookies, headers } from 'next/headers'
import { redirect as nextRedirect } from 'next/navigation'
import { createCognitoApi } from '@/lib/auth/cognito-api'
import { createCognitoLogoutUrl } from '@/lib/auth/cognito-oauth'
import { AFTER_SIGN_OUT_COOKIE, AFTER_SIGN_OUT_COOKIE_MAX_AGE_SECONDS } from '@/lib/auth/after-sign-out'
import { getCognitoEnvironment, publicEnvironment } from '@/lib/env'
import { trustedClientIp } from '@/lib/http/client-ip'
import { createAuthActionHandlers, type AuthActionState } from './action-handlers'
import { createCognitoAuthActions } from './cognito-actions'
import { createProductionAuthEmailLimiter } from './email-limits-runtime'
import { TEST_RUN_HEADER } from './signup-gate'
import { signupGate } from './signup-gate-runtime'
import { createMfaSignInActions, createMfaSignInHandler } from './mfa-sign-in'
import { getAwsVerifiedUser } from './aws-queries'
import { accountSecurityKey } from '@/features/account-security/keys'
import { signMfaChallenge } from '@/features/account-security/mfa-challenge-binding'
import { currentSessionId, sessionControls } from '@/features/account-security/session-runtime'
import { currentSiteOrigin } from '@/lib/site-url-request'

export type { AuthActionState } from './action-handlers'

type CognitoActions = ReturnType<typeof createCognitoAuthActions>

const authEmailLimiter = createProductionAuthEmailLimiter()

async function getProductionActions(): Promise<CognitoActions> {
  const cookieStore = await cookies()
  const environment = getCognitoEnvironment()
  const api = createCognitoApi({
    region: environment.AWS_COGNITO_REGION,
    clientId: environment.AWS_COGNITO_CLIENT_ID,
  })

  return createCognitoAuthActions({
    api,
    cookieStore: cookieStore as unknown as Parameters<typeof createCognitoAuthActions>[0]['cookieStore'],
    siteUrl: publicEnvironment.NEXT_PUBLIC_SITE_URL,
    allowInsecureHttpCookies: environment.AWS_COGNITO_ALLOW_INSECURE_HTTP_COOKIES,
    emailLimiter: authEmailLimiter,
    clientIp: trustedClientIp(await headers()),
    signMfaChallenge: (challenge) => signMfaChallenge(accountSecurityKey('mfa-challenge-binding'), challenge),
    signupGate,
    testRunHeader: (await headers()).get(TEST_RUN_HEADER),
  })
}

/** Round H (H3): sign-out is per device: this device's session row is signed out before the cookies go. */
async function signOutThisDevice() {
  try {
    const user = await getAwsVerifiedUser()
    if (!user) return
    const sessionId = await currentSessionId(user.id)
    if (sessionId) await sessionControls.signOutSession(user.id, sessionId, 'signed_out')
  } catch {
    // Signing out must always finish; the Cognito refresh token is still revoked and the cookies cleared.
  }
}

const handlers = createAuthActionHandlers({
  getActions: getProductionActions,
  redirect: nextRedirect,
  getSignOutDestination: async () => {
    const environment = getCognitoEnvironment()
    if (!environment.AWS_COGNITO_DOMAIN) return '/'
    return createCognitoLogoutUrl({
      domain: environment.AWS_COGNITO_DOMAIN,
      clientId: environment.AWS_COGNITO_CLIENT_ID,
      // Domain move: Cognito returns the visitor to the host they signed out on (each is a registered logout URL).
      siteUrl: await currentSiteOrigin(),
    })
  },
})

const mfaSignInHandler = createMfaSignInHandler({
  getActions: async () => {
    const cookieStore = await cookies()
    const environment = getCognitoEnvironment()
    return createMfaSignInActions({
      api: createCognitoApi({
        region: environment.AWS_COGNITO_REGION,
        clientId: environment.AWS_COGNITO_CLIENT_ID,
      }),
      cookieStore: cookieStore as unknown as Parameters<typeof createMfaSignInActions>[0]['cookieStore'],
      siteUrl: publicEnvironment.NEXT_PUBLIC_SITE_URL,
      allowInsecureHttpCookies: environment.AWS_COGNITO_ALLOW_INSECURE_HTTP_COOKIES,
    })
  },
  redirect: nextRedirect,
})

export async function signIn(state: AuthActionState, formData: FormData): Promise<AuthActionState> {
  return handlers.signIn(state, formData)
}

export async function signUp(state: AuthActionState, formData: FormData): Promise<AuthActionState> {
  return handlers.signUp(state, formData)
}

export async function confirmSignUp(state: AuthActionState, formData: FormData): Promise<AuthActionState> {
  return handlers.confirmSignUp(state, formData)
}

export async function resendConfirmationCode(formData: FormData): Promise<void> {
  return handlers.resendConfirmationCode(formData)
}

export async function requestPasswordReset(state: AuthActionState, formData: FormData): Promise<AuthActionState> {
  return handlers.requestPasswordReset(state, formData)
}

export async function updatePassword(state: AuthActionState, formData: FormData): Promise<AuthActionState> {
  return handlers.updatePassword(state, formData)
}

export async function signOut(): Promise<void> {
  await signOutThisDevice()
  return handlers.signOut()
}

/**
 * Onboarding's "Not you? Use a different email": signs out like `signOut`, then the proxy sends
 * the site root (Cognito's only allowed logout return) on to sign-up.
 */
export async function signOutToSignUp(): Promise<void> {
  const cookieStore = await cookies()
  cookieStore.set(AFTER_SIGN_OUT_COOKIE, '/auth/sign-up', {
    httpOnly: true,
    sameSite: 'lax',
    // Secure whenever the site is HTTPS (production), like the Cognito session cookies.
    secure: new URL(publicEnvironment.NEXT_PUBLIC_SITE_URL).protocol === 'https:',
    path: '/',
    maxAge: AFTER_SIGN_OUT_COOKIE_MAX_AGE_SECONDS,
  })
  await signOutThisDevice()
  return handlers.signOut()
}

/** Round 14 (2.11): the authenticator-code step after a correct password. */
export async function confirmSignInMfa(state: AuthActionState, formData: FormData): Promise<AuthActionState> {
  return mfaSignInHandler(state, formData)
}
