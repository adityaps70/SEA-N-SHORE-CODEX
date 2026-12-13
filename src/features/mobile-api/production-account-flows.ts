import { accountSecurityKey } from '@/features/account-security/keys'
import { createCognitoAuthActions } from '@/features/auth/cognito-actions'
import { createProductionAuthEmailLimiter } from '@/features/auth/email-limits-runtime'
import { signupGate } from '@/features/auth/signup-gate-runtime'
import { trustedClientIp } from '@/lib/http/client-ip'
import { siteOrigin } from '@/lib/site-url'
import { createMobileAccountFlows } from './account-flows'
import { issueIntegrityChallenge } from './app-integrity/challenge'
import { appAttestConfig, appSignUpMode, MOBILE_APP_PACKAGE, playIntegrityConfig } from './app-integrity/config'
import { createPlayIntegrityDecoder, parseServiceAccount } from './app-integrity/play-integrity'
import { createAppIntegrityVerifier } from './app-integrity/verifier'
import { mobileCognitoApi } from './production-auth-flows'

const emailLimiter = createProductionAuthEmailLimiter()

/** These flows never read or write cookies; the website's actions get an empty store. */
const noCookies = { get: () => undefined, set: () => undefined, delete: () => undefined }

let decoder: { json: string; decode: ReturnType<typeof createPlayIntegrityDecoder> } | null = null

/** Google's decoder for the configured service account (cached), or null until PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON is set. */
function playDecoder() {
  const json = process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON ?? ''
  const serviceAccount = parseServiceAccount(json)
  if (!serviceAccount) return null
  if (decoder?.json !== json) decoder = { json, decode: createPlayIntegrityDecoder({ serviceAccount, packageName: MOBILE_APP_PACKAGE }) }
  return decoder.decode
}

const integrityKey = () => accountSecurityKey('mobile-integrity-challenge')

export const mobileAccountFlows = createMobileAccountFlows({
  actions: (request, options) => {
    const api = mobileCognitoApi()
    if (!api) return null
    return createCognitoAuthActions({
      api,
      cookieStore: noCookies,
      siteUrl: siteOrigin(),
      emailLimiter,
      clientIp: trustedClientIp(request.headers),
      // App Attest / Play Integrity passed: it stands in for Turnstile at the gate; every other rule still applies.
      signupGate: options?.appVerified
        ? { check: (input: Parameters<typeof signupGate.check>[0]) => signupGate.check({ ...input, appVerified: true }) }
        : signupGate,
      // The CI test bypass is for the website's test runs only.
      testRunHeader: null,
    })
  },
  signUpMode: () => appSignUpMode(),
  issueChallenge: () => {
    const key = integrityKey()
    return key ? issueIntegrityChallenge(key, Date.now()) : null
  },
  verifyAppIntegrity: (proof, email) => createAppIntegrityVerifier({
    challengeKey: integrityKey,
    appAttest: appAttestConfig(),
    play: playIntegrityConfig(),
    decodePlayIntegrity: playDecoder(),
  })(proof, email),
})
