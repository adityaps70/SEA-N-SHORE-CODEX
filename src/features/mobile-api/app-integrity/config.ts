import { configuredSecret } from '@/features/auth/signup-gate'
import { APPLE_APP_ATTESTATION_ROOT_CA } from './apple-root-ca'
import type { AppAttestConfig } from './app-attest'
import type { PlayIntegrityConfig } from './play-integrity'

/**
 * App sign-up's switch and settings (owner, 13 Dec 2026). The switch stays OFF until the store accounts exist; the
 * Architecture session sets these on the web task:
 *
 * - MOBILE_APP_SIGN_UP_ENABLED   "true" turns app sign-up on (anything else: off).
 * - APPLE_TEAM_ID                the Apple Developer team id (10 letters/digits; public).
 * - MOBILE_APP_ATTEST_ALLOW_DEVELOPMENT  "true" only on staging, for Xcode/EAS development builds.
 * - PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON  SECRET (SSM SecureString): the Google Cloud service account key.
 * - PLAY_APP_SIGNING_CERT_SHA256 Play Console's app signing key SHA-256, comma separated (public).
 *
 * With the switch on, each platform works only once its own settings are present; a platform without them refuses
 * sign-up rather than letting it through unchecked.
 */
export const MOBILE_APP_PACKAGE = 'net.seanshore.app'

type Environment = Readonly<Record<string, string | undefined>>

export type AppSignUpMode =
  /** No Turnstile on this server (a developer's machine): sign-up works as on the website there. */
  | 'open'
  /** The switch is on: sign-up needs Apple's or Google's proof. */
  | 'app_check'
  /** Turnstile is configured and the switch is off: no app sign-up. */
  | 'off'

export function appSignUpMode(environment: Environment = process.env): AppSignUpMode {
  if (environment.MOBILE_APP_SIGN_UP_ENABLED?.trim() === 'true') return 'app_check'
  return configuredSecret(environment.TURNSTILE_SECRET_KEY) ? 'off' : 'open'
}

export function appAttestConfig(environment: Environment = process.env): AppAttestConfig {
  const teamId = environment.APPLE_TEAM_ID?.trim() ?? ''
  const valid = /^[A-Z0-9]{10}$/.test(teamId)
  return {
    appId: `${valid ? teamId : 'UNSET'}.${MOBILE_APP_PACKAGE}`,
    rootCaPem: valid ? APPLE_APP_ATTESTATION_ROOT_CA : null,
    allowDevelopment: environment.MOBILE_APP_ATTEST_ALLOW_DEVELOPMENT?.trim() === 'true',
  }
}

export function playIntegrityConfig(environment: Environment = process.env): PlayIntegrityConfig {
  const digests = (environment.PLAY_APP_SIGNING_CERT_SHA256 ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => /^[0-9A-Fa-f:]{95}$/.test(value)
      ? Buffer.from(value.replace(/:/g, ''), 'hex').toString('base64url')
      : value)
  return { packageName: MOBILE_APP_PACKAGE, certificateDigests: digests }
}
