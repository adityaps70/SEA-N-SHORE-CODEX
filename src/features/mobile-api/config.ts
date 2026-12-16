import { BUSINESS } from '@/config/business'
import { APP_VIEW_PAGES } from '@/features/app-view/paths'
import { MOBILE_API_VERSION } from './http'
import { appleSignInConfig } from './apple/config'
import { mobileCognitoClientId } from './mobile-client'

/**
 * Mobile app (API v1): GET /api/mobile/v1/config, read by the app at start-up before sign-in.
 *
 * - `minimumAppVersion`: an app older than this shows a native "Please update" screen instead of failing on an API it
 *   no longer understands. Raise it only when an older app would break.
 * - `links`: the legal and help pages the app opens in the in-app browser (the only web pages it shows), in their app
 *   view (no site header or footer, no link to a page that sells).
 * - `support`: the published contact details (Apple guideline 1.2), from the one business-details source.
 * - `signIn`: what the app needs to start Google sign-in, read from the server's settings so the sign-in domain is
 *   never built into the app (the sign-in domain moves in January; Architecture answer a, 13 Dec). `google` is
 *   null until the server has the sign-in domain, Google turned on and the app's own Cognito client. `redirectUri` is
 *   the store app's; `redirectUris` adds the staff test build's (older apps read only `redirectUri`). `apple` is true
 *   once the server has its Sign in with Apple settings (apple/config.ts) and the app's client; the app shows the
 *   Apple button only then.
 *
 * No secrets and nothing member-specific: this answer is public.
 */
export const MINIMUM_APP_VERSION = { ios: '1.0.0', android: '1.0.0' } as const

/**
 * The app view (src/app/(app-view)/app-view): the same pages without the site header and footer, and with no link to a
 * page that sells (the store apps sell nothing). `refunds` stays the website page for older apps; the current app no
 * longer shows it.
 */
const LEGAL_PATHS = {
  terms: APP_VIEW_PAGES['/terms'],
  privacy: APP_VIEW_PAGES['/privacy'],
  refunds: '/refunds',
  copyright: APP_VIEW_PAGES['/copyright'],
  help: APP_VIEW_PAGES['/help'],
  contact: APP_VIEW_PAGES['/contact'],
} as const

/** The app's sign-in redirect (registered on the "mobile" Cognito client). */
export const MOBILE_AUTH_REDIRECT_URI = 'net.seanshore.app://auth/callback'

/**
 * The staff test build's redirect (app ID net.seanshore.app.preview, its own URL scheme so it can sit next to the
 * store app). Architecture registers it on the same "mobile" client (Dec 2026).
 */
export const MOBILE_PREVIEW_AUTH_REDIRECT_URI = 'net.seanshore.app.preview://auth/callback'

/** Every redirect the app may use; POST /auth/google accepts exactly these. The store app's comes first. */
export const MOBILE_AUTH_REDIRECT_URIS = [MOBILE_AUTH_REDIRECT_URI, MOBILE_PREVIEW_AUTH_REDIRECT_URI] as const

type Environment = Readonly<Record<string, string | undefined>>

/** A bare host name (e.g. auth.example.org): no scheme, path, port or user. */
function signInDomain(value: string | undefined): string | null {
  const domain = value?.trim().toLowerCase()
  return domain && /^(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain)
    ? domain
    : null
}

export function mobileSignInConfig(environment: Environment = process.env) {
  const domain = signInDomain(environment.AWS_COGNITO_DOMAIN)
  const clientId = mobileCognitoClientId(environment)
  const google = environment.AWS_COGNITO_GOOGLE_ENABLED === 'true' && domain && clientId
    ? { domain, clientId, redirectUri: MOBILE_AUTH_REDIRECT_URI, redirectUris: [...MOBILE_AUTH_REDIRECT_URIS] }
    : null
  const apple = Boolean(clientId) && appleSignInConfig(environment) !== null
  return { google, apple }
}

export function mobileConfig(siteOrigin: string, environment: Environment = process.env) {
  const links = Object.fromEntries(
    Object.entries(LEGAL_PATHS).map(([key, path]) => [key, new URL(path, siteOrigin).toString()]),
  ) as Record<keyof typeof LEGAL_PATHS, string>

  return {
    apiVersion: MOBILE_API_VERSION,
    minimumAppVersion: MINIMUM_APP_VERSION,
    links,
    support: {
      email: BUSINESS.email,
      phone: BUSINESS.phone.tel,
      phoneDisplay: BUSINESS.phone.display,
      hours: BUSINESS.supportHours,
      responseTime: BUSINESS.responseTime,
    },
    operator: BUSINESS.legalName,
    signIn: mobileSignInConfig(environment),
  }
}
