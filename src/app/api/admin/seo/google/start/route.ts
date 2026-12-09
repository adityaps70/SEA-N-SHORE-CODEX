import { cookies } from 'next/headers'
import { requirePlatformAdministratorUser } from '@/features/admin/access'
import { siteOrigin } from '@/features/learning/course-seo'
import {
  GOOGLE_OAUTH_CALLBACK_PATH,
  GOOGLE_OAUTH_STATE_COOKIE,
  GOOGLE_OAUTH_STATE_MAX_AGE_SECONDS,
  googleAuthorizationUrl,
  googleOAuthConfig,
  googleOAuthRedirectUri,
  newOAuthState,
} from '@/features/seo-dashboard/google-connection'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function redirectTo(location: string) {
  return new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'private, no-store' } })
}

/**
 * SEO round 1 (10, fallback): Admin › SEO › "Connect Google account" is a plain link here (not a form: the page's
 * form-action policy only allows our own origins, so a form could not continue to Google). Platform administrators
 * only. Sets the one-time state cookie, readable only by the callback route, and sends the administrator to Google.
 */
export async function GET() {
  try {
    await requirePlatformAdministratorUser()
  } catch {
    return redirectTo(`${siteOrigin()}/admin/seo?google=forbidden`)
  }
  const config = googleOAuthConfig()
  if (!config) return redirectTo(`${siteOrigin()}/admin/seo?google=not_configured`)
  const state = newOAuthState()
  ;(await cookies()).set(GOOGLE_OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: GOOGLE_OAUTH_CALLBACK_PATH,
    maxAge: GOOGLE_OAUTH_STATE_MAX_AGE_SECONDS,
  })
  return redirectTo(googleAuthorizationUrl({ clientId: config.clientId, redirectUri: googleOAuthRedirectUri(), state }))
}
