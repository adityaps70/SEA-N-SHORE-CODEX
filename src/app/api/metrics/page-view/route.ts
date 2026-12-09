import { siteVisitsRepository } from '@/features/site-visits/repository'
import { isBotUserAgent, visitCountry, visitDay, visitDevice, visitorCode, visitPath, visitSource } from '@/features/site-visits/visit-policy'
import { COGNITO_COOKIE_NAMES } from '@/lib/auth/cognito-cookies'
import { trustedClientIp } from '@/lib/http/client-ip'
import { createPublicPageRateLimiter } from '@/lib/http/public-page-rate-limit'
import { isSameSiteRequest } from '@/lib/http/same-origin'
import { siteOrigins } from '@/lib/site-url'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const allow = createPublicPageRateLimiter({ windowMs: 60_000, maxPerWindow: 120 })

function hosts() {
  return siteOrigins().flatMap((origin) => {
    try {
      return [new URL(origin).hostname.toLowerCase()]
    } catch {
      return []
    }
  })
}

function hasSessionCookie(request: Request) {
  const cookie = request.headers.get('cookie') ?? ''
  return cookie.split(';').some((part) => {
    const name = part.split('=')[0]?.trim()
    return name === COGNITO_COOKIE_NAMES.access || name === COGNITO_COOKIE_NAMES.refresh
  })
}

/**
 * SEO round 1 (9): one page view from our own beacon (features/site-visits). Always answers 204 (except a foreign or
 * malformed request), so the page never waits on it or shows an error; a view that cannot be counted is dropped.
 */
export async function POST(request: Request) {
  if (!isSameSiteRequest(request)) return new Response(null, { status: 403, headers: NO_STORE })
  const userAgent = request.headers.get('user-agent') ?? ''
  const ip = trustedClientIp(request.headers)
  if (!ip || isBotUserAgent(userAgent) || !allow(ip)) return new Response(null, { status: 204, headers: NO_STORE })

  let body: { p?: unknown; r?: unknown }
  try {
    const text = await request.text()
    if (text.length > 4000) return new Response(null, { status: 400, headers: NO_STORE })
    body = JSON.parse(text) as { p?: unknown; r?: unknown }
  } catch {
    return new Response(null, { status: 400, headers: NO_STORE })
  }
  const path = visitPath(body?.p)
  if (!path) return new Response(null, { status: 204, headers: NO_STORE })

  try {
    const day = visitDay(new Date())
    const key = await siteVisitsRepository.dayKey(day)
    await siteVisitsRepository.record({
      day,
      path,
      visitor: visitorCode({ salt: key, ip, userAgent }),
      source: visitSource(body?.r, hosts()),
      country: visitCountry(request.headers.get('cloudfront-viewer-country')),
      device: visitDevice(userAgent),
      member: hasSessionCookie(request),
    })
  } catch (error) {
    // 42P01: the visits table is not there yet (migration 0120); nothing to report.
    if ((error as { code?: string } | null)?.code !== '42P01') {
      console.error('[page_view_record_failed]', { code: (error as { code?: string } | null)?.code ?? null })
    }
  }
  return new Response(null, { status: 204, headers: NO_STORE })
}
