import { siteOrigin } from '@/features/learning/course-seo'

/**
 * SEO round 1 (10): how the worker reaches Google. Nothing here is needed for the site to run: until Google is
 * connected, the dashboard shows sample data and the worker skips the Google refresh.
 *
 * - GOOGLE_SEO_SERVICE_ACCOUNT_JSON (secret, from SSM): the service account's JSON key. It must be added as a user of
 *   the Search Console property (Full, for URL Inspection). Optional: when Search Console will not accept the service
 *   account, an administrator connects their own Google account instead (google-connection.ts).
 * - GOOGLE_SEARCH_CONSOLE_PROPERTY (optional): the property, e.g. "sc-domain:example.com" or "https://example.com/".
 *   Defaults to the domain property of the site address.
 * - GOOGLE_PAGESPEED_API_KEY (secret, optional): raises the PageSpeed Insights quota; it works without one.
 */
export type GoogleServiceAccount = { clientEmail: string; privateKey: string; tokenUri: string }

export type GoogleSeoConfig = {
  /** Null when no service account key is set (the connected Google account, if any, is used instead). */
  account: GoogleServiceAccount | null
  property: string
  pageSpeedKey: string | null
}

export function parseServiceAccount(raw: string | undefined | null): GoogleServiceAccount | null {
  if (!raw?.trim()) return null
  try {
    const value = JSON.parse(raw) as { client_email?: unknown; private_key?: unknown; token_uri?: unknown; type?: unknown }
    if (value.type !== 'service_account' || typeof value.client_email !== 'string' || typeof value.private_key !== 'string') return null
    if (!value.private_key.includes('PRIVATE KEY')) return null
    const tokenUri = typeof value.token_uri === 'string' && value.token_uri.startsWith('https://') ? value.token_uri : 'https://oauth2.googleapis.com/token'
    return { clientEmail: value.client_email, privateKey: value.private_key, tokenUri }
  } catch {
    return null
  }
}

export function defaultSearchConsoleProperty(origin = siteOrigin()) {
  try {
    return `sc-domain:${new URL(origin).hostname.replace(/^www\./, '')}`
  } catch {
    return null
  }
}

export function googleSeoConfig(env: Record<string, string | undefined> = process.env): GoogleSeoConfig | null {
  const property = env.GOOGLE_SEARCH_CONSOLE_PROPERTY?.trim() || defaultSearchConsoleProperty()
  if (!property) return null
  return {
    account: parseServiceAccount(env.GOOGLE_SEO_SERVICE_ACCOUNT_JSON),
    property,
    pageSpeedKey: env.GOOGLE_PAGESPEED_API_KEY?.trim() || null,
  }
}
