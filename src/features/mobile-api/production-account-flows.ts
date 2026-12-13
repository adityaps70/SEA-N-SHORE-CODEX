import { createCognitoAuthActions } from '@/features/auth/cognito-actions'
import { createProductionAuthEmailLimiter } from '@/features/auth/email-limits-runtime'
import { configuredSecret } from '@/features/auth/signup-gate'
import { signupGate } from '@/features/auth/signup-gate-runtime'
import { trustedClientIp } from '@/lib/http/client-ip'
import { siteOrigin } from '@/lib/site-url'
import { createMobileAccountFlows } from './account-flows'
import { mobileCognitoApi } from './production-auth-flows'

const emailLimiter = createProductionAuthEmailLimiter()

/** These flows never read or write cookies; the website's actions get an empty store. */
const noCookies = { get: () => undefined, set: () => undefined, delete: () => undefined }

export const mobileAccountFlows = createMobileAccountFlows({
  actions: (request) => {
    const api = mobileCognitoApi()
    if (!api) return null
    return createCognitoAuthActions({
      api,
      cookieStore: noCookies,
      siteUrl: siteOrigin(),
      emailLimiter,
      clientIp: trustedClientIp(request.headers),
      signupGate,
      // The CI test bypass is for the website's test runs only.
      testRunHeader: null,
    })
  },
  // Turnstile configured (staging, production): no app sign-up until the owner picks the app's bot check.
  appSignUpAllowed: () => !configuredSecret(process.env.TURNSTILE_SECRET_KEY),
})
