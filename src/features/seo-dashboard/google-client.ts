import { createSign } from 'node:crypto'
import type { GoogleServiceAccount } from './google-config'

/**
 * SEO round 1 (10): the three Google APIs the dashboard reads, called with plain fetch (no Google SDK). The service
 * account signs a short JWT for a one-hour access token (read-only Search Console scope).
 */
export const SEARCH_CONSOLE_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly'

type Fetch = typeof fetch

export class GoogleApiError extends Error {
  constructor(readonly api: 'token' | 'search_analytics' | 'url_inspection' | 'pagespeed', readonly status: number, readonly reason: string) {
    super(`google_${api}_${status}`)
  }

  /** 401/403: the key is wrong, or the service account lacks access to the property (or Full permission). */
  get refused() {
    return this.status === 401 || this.status === 403
  }
}

function base64url(value: string | Buffer) {
  return Buffer.from(value).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
}

export function serviceAccountAssertion(account: GoogleServiceAccount, scope: string, nowSeconds: number) {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = base64url(JSON.stringify({ iss: account.clientEmail, scope, aud: account.tokenUri, iat: nowSeconds, exp: nowSeconds + 3600 }))
  const signer = createSign('RSA-SHA256')
  signer.update(`${header}.${claims}`)
  return `${header}.${claims}.${base64url(signer.sign(account.privateKey))}`
}

async function reasonFrom(response: Response) {
  try {
    const body = await response.json() as { error?: { status?: string; message?: string } | string; error_description?: string }
    if (typeof body.error === 'string') return body.error
    return body.error?.status ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

export function createGoogleClient(input: { account: GoogleServiceAccount; fetch?: Fetch; now?: () => number }) {
  const fetcher = input.fetch ?? fetch
  const now = input.now ?? Date.now
  let token: { value: string; expiresAt: number } | null = null

  async function accessToken() {
    if (token && token.expiresAt > now() + 60_000) return token.value
    const assertion = serviceAccountAssertion(input.account, SEARCH_CONSOLE_SCOPE, Math.floor(now() / 1000))
    const response = await fetcher(input.account.tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    })
    if (!response.ok) throw new GoogleApiError('token', response.status, await reasonFrom(response))
    const body = await response.json() as { access_token?: string; expires_in?: number }
    if (!body.access_token) throw new GoogleApiError('token', 500, 'no_token')
    token = { value: body.access_token, expiresAt: now() + (body.expires_in ?? 3600) * 1000 }
    return token.value
  }

  async function postJson<T>(api: GoogleApiError['api'], url: string, body: unknown): Promise<T> {
    const response = await fetcher(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new GoogleApiError(api, response.status, await reasonFrom(response))
    return await response.json() as T
  }

  /** Search performance rows (Search Console data is about two days behind). */
  async function searchAnalytics(property: string, request: {
    startDate: string
    endDate: string
    dimensions: string[]
    rowLimit?: number
    type?: 'web'
    dimensionFilterGroups?: unknown[]
  }) {
    const url = `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`
    const body = await postJson<{ rows?: Array<{ keys?: string[]; clicks?: number; impressions?: number; position?: number }> }>(
      'search_analytics', url, { type: 'web', dataState: 'final', rowLimit: 250, ...request },
    )
    return body.rows ?? []
  }

  /** Google's index status for one address (quota: 2,000 a day per property). */
  async function inspectUrl(property: string, url: string) {
    return postJson<{ inspectionResult?: UrlInspectionResult }>(
      'url_inspection', 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', { inspectionUrl: url, siteUrl: property, languageCode: 'en-US' },
    )
  }

  return { accessToken, searchAnalytics, inspectUrl }
}

export type UrlInspectionResult = {
  indexStatusResult?: {
    verdict?: string
    coverageState?: string
    indexingState?: string
    googleCanonical?: string
    lastCrawlTime?: string
  }
  richResultsResult?: {
    verdict?: string
    detectedItems?: Array<{ richResultType?: string; items?: Array<{ issues?: Array<{ severity?: string }> }> }>
  }
}

/** PageSpeed Insights lab and field numbers for one address (no sign-in; an API key only raises the quota). */
export async function runPageSpeed(input: { url: string; strategy: 'mobile' | 'desktop'; key: string | null; fetch?: Fetch }) {
  const params = new URLSearchParams({ url: input.url, strategy: input.strategy, category: 'performance' })
  if (input.key) params.set('key', input.key)
  const response = await (input.fetch ?? fetch)(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${params}`)
  if (!response.ok) throw new GoogleApiError('pagespeed', response.status, await reasonFrom(response))
  const body = await response.json() as {
    lighthouseResult?: { categories?: { performance?: { score?: number } }; audits?: Record<string, { numericValue?: number }> }
    loadingExperience?: { metrics?: Record<string, { percentile?: number }> }
  }
  const audits = body.lighthouseResult?.audits ?? {}
  const field = body.loadingExperience?.metrics ?? {}
  const round = (value: number | undefined) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null)
  const score = body.lighthouseResult?.categories?.performance?.score
  return {
    performance: typeof score === 'number' ? Math.round(score * 100) : null,
    lcpMs: round(audits['largest-contentful-paint']?.numericValue),
    cls: typeof audits['cumulative-layout-shift']?.numericValue === 'number' ? Number(audits['cumulative-layout-shift']!.numericValue!.toFixed(3)) : null,
    tbtMs: round(audits['total-blocking-time']?.numericValue),
    // Field data (real Chrome users), when Google has enough of it.
    inpMs: round(field.INTERACTION_TO_NEXT_PAINT?.percentile),
  }
}
