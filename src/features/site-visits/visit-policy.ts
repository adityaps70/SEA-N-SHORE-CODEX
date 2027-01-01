import { createHash } from 'node:crypto'

/**
 * SEO round 1 (9): our own page-visit counting. No cookies, no IP addresses stored, nothing sent to another company.
 * Each visit keeps: the day (India time), the page, an anonymous visitor code, where the visit came from (a site name
 * such as google.com, "direct" or "internal"), the country CloudFront reports, the device type and whether the
 * visitor was signed in. The visitor code is a hash of a random key for that day with the IP address and browser; the
 * key is deleted after two days, so a code can never be traced back to an address or linked across days.
 */

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const SLUG = '[a-z0-9][a-z0-9-]{0,119}'

/** Public pages counted by their own address. */
const EXACT_PATHS = new Set([
  '/', '/jobs', '/learn', '/learn/incidents', '/guides', '/events', '/pricing', '/about', '/help', '/contact', '/newsletter', '/accessibility',
  '/privacy', '/terms', '/refunds', '/shipping', '/copyright', '/auth/sign-in', '/auth/sign-up',
])

const PUBLIC_PATTERNS = [
  new RegExp(`^/jobs/${UUID}$`),
  new RegExp(`^/learn/courses/${SLUG}$`),
  // Incidents (26 Dec): each incident's page.
  new RegExp(`^/learn/incidents/${SLUG}$`),
  new RegExp(`^/guides/${SLUG}$`),
  new RegExp(`^/events/${UUID}$`),
  new RegExp(`^/help/${SLUG}$`),
  new RegExp(`^/organizations/(?!register$)${SLUG}$`),
]

/** Pages that are not counted at all. */
const NOT_COUNTED = /^\/(admin|api|_next)(\/|$)/

export const MEMBER_PAGES_PATH = '(signed-in pages)'
export const PROFILE_PAGES_PATH = '/people/(profile)'
export const VISIT_PATH_MAX = 200

/**
 * The page a visit is counted under, or null when it is not counted. Public pages keep their address; member
 * profiles are counted together (no one's name is kept), and every other page as "(signed-in pages)", so private
 * addresses such as a conversation are never stored.
 */
export function visitPath(pathname: unknown): string | null {
  if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.length > 500) return null
  let path = pathname.split(/[?#]/)[0]!.toLowerCase()
  if (path.length > 1) path = path.replace(/\/+$/, '')
  if (NOT_COUNTED.test(path)) return null
  if (EXACT_PATHS.has(path) || PUBLIC_PATTERNS.some((pattern) => pattern.test(path))) return path.slice(0, VISIT_PATH_MAX)
  if (/^\/people\/[^/]+$/.test(path)) return PROFILE_PAGES_PATH
  return MEMBER_PAGES_PATH
}

const BOT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|whatsapp|telegram|curl|wget|python|axios|node-fetch|go-http|java\/|monitor|uptime/i

export function isBotUserAgent(userAgent: string | null | undefined) {
  return !userAgent || userAgent.length < 20 || BOT.test(userAgent)
}

export type VisitDevice = 'mobile' | 'tablet' | 'desktop'

export function visitDevice(userAgent: string): VisitDevice {
  if (/ipad|tablet|kindle|silk|(android(?!.*mobile))/i.test(userAgent)) return 'tablet'
  if (/mobi|iphone|ipod|android/i.test(userAgent)) return 'mobile'
  return 'desktop'
}

/**
 * Where the visit came from: "direct" (typed, bookmarked or an app that sends no referrer), "internal" (a page on
 * this site) or the other site's name without "www.", e.g. "google.com".
 */
export function visitSource(referrer: unknown, siteHosts: readonly string[]): string {
  if (typeof referrer !== 'string' || !referrer) return 'direct'
  let host: string
  try {
    host = new URL(referrer).hostname.toLowerCase()
  } catch {
    return 'direct'
  }
  if (!host) return 'direct'
  host = host.replace(/^www\./, '')
  if (siteHosts.some((site) => site.replace(/^www\./, '') === host)) return 'internal'
  return host.slice(0, 100)
}

/** Two-letter country code from CloudFront, or null. */
export function visitCountry(value: string | null | undefined) {
  const code = (value ?? '').trim().toUpperCase()
  return /^[A-Z]{2}$/.test(code) && code !== 'XX' ? code : null
}

const IST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })

/** The visit's day in India time, as YYYY-MM-DD. */
export function visitDay(now: Date) {
  return IST_DAY.format(now)
}

/** The anonymous visitor code for one day. The IP address is used here and never stored. */
export function visitorCode(input: { salt: string; ip: string; userAgent: string }) {
  return createHash('sha256').update(`${input.salt}\n${input.ip}\n${input.userAgent}`).digest('hex').slice(0, 20)
}
