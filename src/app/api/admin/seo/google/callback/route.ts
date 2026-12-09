import { cookies } from 'next/headers'
import { requirePlatformAdministratorUser } from '@/features/admin/access'
import { googleSeoConfig } from '@/features/seo-dashboard/google-config'
import {
  GOOGLE_OAUTH_CALLBACK_PATH,
  GOOGLE_OAUTH_STATE_COOKIE,
  exchangeAuthorizationCode,
  googleOAuthConfig,
  googleOAuthRedirectUri,
  revokeRefreshToken,
  sameOAuthState,
  sealRefreshToken,
  searchConsolePermission,
} from '@/features/seo-dashboard/google-connection'
import { seoDashboardRepository, SeoTablesUnavailableError } from '@/features/seo-dashboard/repository'
import { siteOrigin } from '@/features/learning/course-seo'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export type GoogleConnectOutcome =
  | 'connected' | 'forbidden' | 'state_mismatch' | 'denied' | 'not_configured' | 'no_refresh_token'
  | 'scope_missing' | 'no_access' | 'table_missing' | 'failed'

function back(outcome: GoogleConnectOutcome) {
  return new Response(null, {
    status: 303,
    headers: { Location: `${siteOrigin()}/admin/seo?google=${outcome}`, 'Cache-Control': 'private, no-store' },
  })
}

/**
 * SEO round 1 (10, fallback): Google sends the administrator back here after "Connect Google account". Checks, in
 * order: a platform administrator, the one-time state from this browser's Connect click, consent, a refresh token
 * with the read-only Search Console scope, and that the account can see the Search Console property. Only then is the
 * refresh token sealed and saved. Tokens are never logged; failures log a short code only.
 */
export async function GET(request: Request) {
  let admin: Awaited<ReturnType<typeof requirePlatformAdministratorUser>>
  try {
    admin = await requirePlatformAdministratorUser()
  } catch {
    return back('forbidden')
  }

  const cookieStore = await cookies()
  const expected = cookieStore.get(GOOGLE_OAUTH_STATE_COOKIE)?.value
  cookieStore.delete({ name: GOOGLE_OAUTH_STATE_COOKIE, path: GOOGLE_OAUTH_CALLBACK_PATH })

  const params = new URL(request.url).searchParams
  if (!sameOAuthState(expected, params.get('state'))) return back('state_mismatch')
  if (params.get('error')) return back('denied')
  const code = params.get('code')
  if (!code) return back('denied')

  const config = googleOAuthConfig()
  const property = googleSeoConfig()?.property
  if (!config || !property) return back('not_configured')

  let refreshToken: string | null = null
  try {
    const tokens = await exchangeAuthorizationCode({ config, code, redirectUri: googleOAuthRedirectUri() })
    refreshToken = tokens.refreshToken
    if (!tokens.refreshToken || !tokens.accessToken) {
      if (tokens.refreshToken) await revokeRefreshToken({ refreshToken: tokens.refreshToken })
      return back('no_refresh_token')
    }
    if (!tokens.scopeGranted) {
      await revokeRefreshToken({ refreshToken: tokens.refreshToken })
      return back('scope_missing')
    }
    const permission = await searchConsolePermission({ accessToken: tokens.accessToken, property })
    if (!permission) {
      await revokeRefreshToken({ refreshToken: tokens.refreshToken })
      return back('no_access')
    }
    await seoDashboardRepository.saveGoogleConnection({
      sealedRefreshToken: sealRefreshToken(config.tokenKey, tokens.refreshToken),
      property,
      permissionLevel: permission,
      connectedBy: admin.id,
    })
    await seoDashboardRepository.audit(admin.id, 'seo.google_connected', { property, permission }).catch(() => undefined)
    return back('connected')
  } catch (error) {
    if (refreshToken) await revokeRefreshToken({ refreshToken })
    if (error instanceof SeoTablesUnavailableError) return back('table_missing')
    const status = (error as { status?: number } | null)?.status
    console.error('[seo_google_connect_failed]', typeof status === 'number' ? `status_${status}` : 'error')
    return back('failed')
  }
}
