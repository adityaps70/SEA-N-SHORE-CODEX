import { generateKeyPairSync, createVerify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { createGoogleClient, GoogleApiError, runPageSpeed, serviceAccountAssertion } from './google-client'
import { configuredValue, defaultSearchConsoleProperty, googleSeoConfig, parseServiceAccount, propertyHost, SITE_ALIAS_HOSTS_FILE, SSM_PLACEHOLDER } from './google-config'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const KEY_JSON = JSON.stringify({ type: 'service_account', client_email: 'seo-reader@example-project.iam.gserviceaccount.com', private_key: PEM, token_uri: 'https://oauth2.googleapis.com/token' })

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('Google connection settings (SEO round 1, item 10)', () => {
  it('reads a service account key and refuses anything else', () => {
    expect(parseServiceAccount(KEY_JSON)).toMatchObject({ clientEmail: 'seo-reader@example-project.iam.gserviceaccount.com', tokenUri: 'https://oauth2.googleapis.com/token' })
    for (const bad of [undefined, '', 'not json', JSON.stringify({ type: 'authorized_user' }), JSON.stringify({ type: 'service_account', client_email: 'x', private_key: 'nope' })]) {
      expect(parseServiceAccount(bad)).toBeNull()
    }
  })

  it('uses the site’s domain property unless one is set', () => {
    expect(defaultSearchConsoleProperty('https://www.example.com')).toBe('sc-domain:example.com')
    expect(googleSeoConfig({ GOOGLE_SEO_SERVICE_ACCOUNT_JSON: KEY_JSON, GOOGLE_SEARCH_CONSOLE_PROPERTY: 'https://example.com/' })).toMatchObject({ property: 'https://example.com/', pageSpeedKey: null })
    // Fallback (10): no service account key is still a config (the connected account or page speed may run).
    expect(googleSeoConfig({ GOOGLE_SEARCH_CONSOLE_PROPERTY: 'sc-domain:example.com', SITE_ALIAS_HOSTS: '' }))
      .toEqual({ account: null, property: 'sc-domain:example.com', previousProperties: [], pageSpeedKey: null })
  })

  it('adds the domain move’s old addresses as previous properties, never the main one', () => {
    expect(propertyHost('sc-domain:Example.com')).toBe('example.com')
    expect(propertyHost('https://www.example.com/')).toBe('example.com')
    expect(propertyHost('not a property')).toBeNull()
    const main = { GOOGLE_SEARCH_CONSOLE_PROPERTY: 'sc-domain:example.net' }
    expect(googleSeoConfig({ ...main, SITE_ALIAS_HOSTS: 'example.in,example.net, example.in\nexample.org' })?.previousProperties)
      .toEqual(['sc-domain:example.in', 'sc-domain:example.org'])
    expect(googleSeoConfig({ ...main, SITE_ALIAS_HOSTS: '' })?.previousProperties).toEqual([])
    // An explicit list wins; "none" turns it off during the move.
    expect(googleSeoConfig({ ...main, SITE_ALIAS_HOSTS: 'example.in', GOOGLE_SEARCH_CONSOLE_PREVIOUS_PROPERTIES: 'https://old.example.com/' })?.previousProperties)
      .toEqual(['https://old.example.com/'])
    expect(googleSeoConfig({ ...main, SITE_ALIAS_HOSTS: 'example.in', GOOGLE_SEARCH_CONSOLE_PREVIOUS_PROPERTIES: 'none' })?.previousProperties).toEqual([])
  })

  it('reads the alias hosts from the move’s host list when the build did not inline them (the worker)', () => {
    const fromFile = readFileSync(SITE_ALIAS_HOSTS_FILE, 'utf8').split(/\s+/).filter(Boolean)
    const previous = googleSeoConfig({ GOOGLE_SEARCH_CONSOLE_PROPERTY: 'sc-domain:example.net' })?.previousProperties
    expect(previous).toEqual(fromFile.map((host) => `sc-domain:${host}`))
  })

  it('treats the SSM placeholder as unset: no service account and no PageSpeed key', () => {
    // Terraform creates the parameters with this value (infra/aws/app/seo-google-secrets.tf); the owner replaces it.
    expect(SSM_PLACEHOLDER).toBe('set-in-aws-console')
    expect(configuredValue(SSM_PLACEHOLDER)).toBeNull()
    expect(configuredValue(` ${SSM_PLACEHOLDER}\n`)).toBeNull()
    expect(configuredValue('  ')).toBeNull()
    expect(configuredValue(undefined)).toBeNull()
    expect(configuredValue(' real-value ')).toBe('real-value')
    expect(parseServiceAccount(SSM_PLACEHOLDER)).toBeNull()
    const placeholders = { GOOGLE_SEO_SERVICE_ACCOUNT_JSON: SSM_PLACEHOLDER, GOOGLE_PAGESPEED_API_KEY: SSM_PLACEHOLDER, GOOGLE_SEARCH_CONSOLE_PROPERTY: 'sc-domain:example.com', SITE_ALIAS_HOSTS: '' }
    expect(googleSeoConfig(placeholders)).toEqual({ account: null, property: 'sc-domain:example.com', previousProperties: [], pageSpeedKey: null })
    // Once the owner sets real values they are used.
    expect(googleSeoConfig({ ...placeholders, GOOGLE_SEO_SERVICE_ACCOUNT_JSON: KEY_JSON, GOOGLE_PAGESPEED_API_KEY: 'pagespeed-key' }))
      .toMatchObject({ account: { clientEmail: 'seo-reader@example-project.iam.gserviceaccount.com' }, pageSpeedKey: 'pagespeed-key' })
  })
})

describe('Google client', () => {
  it('signs a read-only token request that Google can verify', () => {
    const account = parseServiceAccount(KEY_JSON)!
    const jwt = serviceAccountAssertion(account, 'https://www.googleapis.com/auth/webmasters.readonly', 1_765_000_000)
    const [header, claims, signature] = jwt.split('.')
    const verifier = createVerify('RSA-SHA256')
    verifier.update(`${header}.${claims}`)
    expect(verifier.verify(publicKey, Buffer.from(signature!, 'base64url'))).toBe(true)
    expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toEqual({
      iss: account.clientEmail, scope: 'https://www.googleapis.com/auth/webmasters.readonly', aud: account.tokenUri, iat: 1_765_000_000, exp: 1_765_003_600,
    })
  })

  it('gets one token for an hour and asks Search Console for final numbers', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes('oauth2')) return json({ access_token: 'token-1', expires_in: 3600 })
      return json({ rows: [{ keys: ['2026-12-07'], clicks: 3, impressions: 40, position: 9.1 }] })
    })
    const client = createGoogleClient({ account: parseServiceAccount(KEY_JSON)!, fetch: fetcher, now: () => 1_765_000_000_000 })
    const rows = await client.searchAnalytics('sc-domain:example.com', { startDate: '2026-12-01', endDate: '2026-12-07', dimensions: ['date'] })
    await client.searchAnalytics('sc-domain:example.com', { startDate: '2026-12-01', endDate: '2026-12-07', dimensions: ['query'] })
    expect(rows).toEqual([{ keys: ['2026-12-07'], clicks: 3, impressions: 40, position: 9.1 }])
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes('oauth2'))).toHaveLength(1)
    const [url, init] = fetcher.mock.calls[1]!
    expect(url).toBe('https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query')
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer token-1' })
    expect(JSON.parse(String(init?.body))).toMatchObject({ type: 'web', dataState: 'final', dimensions: ['date'] })
  })

  it('reports a refusal as a short code', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => (String(url).includes('oauth2')
      ? json({ access_token: 'token-1' })
      : json({ error: { status: 'PERMISSION_DENIED', message: 'User does not have sufficient permission' } }, 403)))
    const client = createGoogleClient({ account: parseServiceAccount(KEY_JSON)!, fetch: fetcher })
    const error = await client.inspectUrl('sc-domain:example.com', 'https://example.com/jobs').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(GoogleApiError)
    expect(error).toMatchObject({ api: 'url_inspection', status: 403, reason: 'PERMISSION_DENIED', refused: true, message: 'google_url_inspection_403' })
  })

  it('reads the page-speed score, LCP, layout shift and field INP', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json({
      lighthouseResult: { categories: { performance: { score: 0.734 } }, audits: { 'largest-contentful-paint': { numericValue: 2512.4 }, 'cumulative-layout-shift': { numericValue: 0.01234 }, 'total-blocking-time': { numericValue: 180.2 } } },
      loadingExperience: { metrics: { INTERACTION_TO_NEXT_PAINT: { percentile: 170 } } },
    }))
    expect(await runPageSpeed({ url: 'https://example.com/', strategy: 'mobile', key: 'k', fetch: fetcher })).toEqual({ performance: 73, lcpMs: 2512, cls: 0.012, tbtMs: 180, inpMs: 170 })
    const url = new URL(String(fetcher.mock.calls[0]![0]))
    expect(Object.fromEntries(url.searchParams)).toEqual({ url: 'https://example.com/', strategy: 'mobile', category: 'performance', key: 'k' })
  })
})
