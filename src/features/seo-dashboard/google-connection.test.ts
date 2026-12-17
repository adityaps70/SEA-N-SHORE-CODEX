import { describe, expect, it, vi } from 'vitest'
import { createGoogleClient, GoogleApiError, refreshingSource, type TokenSource } from './google-client'
import {
  CONNECTED_SUFFIX,
  deriveTokenKey,
  exchangeAuthorizationCode,
  googleAuthorizationUrl,
  googleOAuthConfig,
  googleOAuthRedirectUri,
  sameOAuthState,
  sealRefreshToken,
  searchConsolePermission,
  unsealRefreshToken,
} from './google-connection'
import { SSM_PLACEHOLDER, googleSeoConfig } from './google-config'
import { syncNotices } from './dashboard'
import { runSeoSyncIfDue } from './sync'

const SECRET = 'k'.repeat(40)
const ENV = { GOOGLE_SEO_OAUTH_CLIENT_ID: 'client-id.apps.example', GOOGLE_SEO_OAUTH_CLIENT_SECRET: 'client-secret', GOOGLE_SEO_TOKEN_KEY: SECRET }
const REFRESH = '1//refresh-token-value'
const NOW = Date.parse('2026-12-09T06:00:00.000Z')

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('Google connection: settings and sealing (SEO round 1, item 10 fallback)', () => {
  it('needs the client id, client secret and a long sealing key', () => {
    expect(googleOAuthConfig(ENV)).toMatchObject({ clientId: 'client-id.apps.example', clientSecret: 'client-secret' })
    expect(googleOAuthConfig({ ...ENV, GOOGLE_SEO_TOKEN_KEY: 'short' })).toBeNull()
    expect(googleOAuthConfig({ ...ENV, GOOGLE_SEO_OAUTH_CLIENT_SECRET: '' })).toBeNull()
    expect(googleOAuthRedirectUri('https://example.com/')).toBe('https://example.com/api/admin/seo/google/callback')
  })

  it('counts a value still holding the SSM placeholder as not configured', () => {
    // Terraform creates the parameters with the placeholder; the owner pastes the real values in the AWS console.
    const placeholders = { GOOGLE_SEO_OAUTH_CLIENT_ID: SSM_PLACEHOLDER, GOOGLE_SEO_OAUTH_CLIENT_SECRET: SSM_PLACEHOLDER, GOOGLE_SEO_TOKEN_KEY: SSM_PLACEHOLDER }
    expect(googleOAuthConfig(placeholders)).toBeNull()
    for (const name of Object.keys(placeholders) as Array<keyof typeof placeholders>) {
      // Any one of the three left as the placeholder keeps the connection off (no half-configured client).
      expect(googleOAuthConfig({ ...ENV, [name]: SSM_PLACEHOLDER }), name).toBeNull()
      expect(googleOAuthConfig({ ...ENV, [name]: ` ${SSM_PLACEHOLDER} ` }), name).toBeNull()
    }
    expect(deriveTokenKey(SSM_PLACEHOLDER)).toBeNull()
    expect(deriveTokenKey(SSM_PLACEHOLDER.repeat(2))).not.toBeNull()
    expect(googleOAuthConfig(ENV)).not.toBeNull()
  })

  it('seals the refresh token so the stored text never contains it, and opens it only with the same key', () => {
    const key = deriveTokenKey(SECRET)!
    const sealed = sealRefreshToken(key, REFRESH)
    expect(sealed).not.toContain(REFRESH)
    expect(sealed).not.toContain(Buffer.from(REFRESH).toString('base64url'))
    expect(sealed.startsWith('g1.')).toBe(true)
    expect(sealRefreshToken(key, REFRESH)).not.toBe(sealed)
    expect(unsealRefreshToken(key, sealed)).toBe(REFRESH)
    expect(unsealRefreshToken(deriveTokenKey('x'.repeat(40))!, sealed)).toBeNull()
    const parts = sealed.split('.')
    // Change the encrypted body's first character: a fixed "AA" ending was already there about 1 run in 4,096.
    const body = parts[3]!
    const tampered = `${body.startsWith('A') ? 'B' : 'A'}${body.slice(1)}`
    expect(tampered).not.toBe(body)
    parts[3] = tampered
    expect(unsealRefreshToken(key, parts.join('.'))).toBeNull()
    expect(unsealRefreshToken(key, 'not-sealed')).toBeNull()
  })

  it('compares the one-time state safely', () => {
    expect(sameOAuthState('abc', 'abc')).toBe(true)
    expect(sameOAuthState('abc', 'abd')).toBe(false)
    expect(sameOAuthState(undefined, 'abc')).toBe(false)
    expect(sameOAuthState('abc', null)).toBe(false)
  })
})

describe('Google connection: sign-in (SEO round 1, item 10 fallback)', () => {
  it('asks only for read-only Search Console access, offline, with the consent screen', () => {
    const url = new URL(googleAuthorizationUrl({ clientId: 'client-id', redirectUri: 'https://example.com/api/admin/seo/google/callback', state: 'state-1' }))
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'client-id',
      redirect_uri: 'https://example.com/api/admin/seo/google/callback',
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/webmasters.readonly',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'false',
      state: 'state-1',
    })
  })

  it('swaps the code for tokens and checks the Search Console scope was granted', async () => {
    const fetcher = vi.fn(async () => json({ access_token: 'access', refresh_token: REFRESH, scope: 'https://www.googleapis.com/auth/webmasters.readonly' }))
    const result = await exchangeAuthorizationCode({ config: googleOAuthConfig(ENV)!, code: 'code-1', redirectUri: 'https://example.com/cb', fetch: fetcher as unknown as typeof fetch })
    expect(result).toEqual({ accessToken: 'access', refreshToken: REFRESH, scopeGranted: true })
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://oauth2.googleapis.com/token')
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
      grant_type: 'authorization_code', code: 'code-1', client_id: 'client-id.apps.example', client_secret: 'client-secret', redirect_uri: 'https://example.com/cb',
    })
    fetcher.mockResolvedValueOnce(json({ access_token: 'access', refresh_token: REFRESH, scope: 'openid' }))
    expect((await exchangeAuthorizationCode({ config: googleOAuthConfig(ENV)!, code: 'c', redirectUri: 'r', fetch: fetcher as unknown as typeof fetch })).scopeGranted).toBe(false)
  })

  it('reads the account’s permission on the property, and null when it cannot see it', async () => {
    const fetcher = vi.fn(async () => json({ siteEntry: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }, { siteUrl: 'sc-domain:other.com', permissionLevel: 'siteUnverifiedUser' }] }))
    const read = (property: string) => searchConsolePermission({ accessToken: 'access', property, fetch: fetcher as unknown as typeof fetch })
    expect(await read('sc-domain:example.com')).toBe('siteOwner')
    expect(await read('sc-domain:other.com')).toBeNull()
    expect(await read('sc-domain:missing.com')).toBeNull()
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toEqual({ Authorization: 'Bearer access' })
  })
})

describe('Search Console with the service account first, the connected account otherwise', () => {
  const source = (kind: TokenSource['kind'], token: string | Error): TokenSource => ({
    kind,
    accessToken: vi.fn(async () => {
      if (token instanceof Error) throw token
      return token
    }),
  })

  it('uses the service account when Search Console accepts it', async () => {
    const fetcher = vi.fn(async () => json({ rows: [] }))
    const client = createGoogleClient({ sources: [source('service_account', 'sa-token'), source('connected_account', 'user-token')], fetch: fetcher as unknown as typeof fetch })
    await client.searchAnalytics('sc-domain:example.com', { startDate: '2026-12-01', endDate: '2026-12-07', dimensions: ['date'] })
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({ Authorization: 'Bearer sa-token' })
    expect(client.activeSource()).toBe('service_account')
  })

  it('moves to the connected account when the service account is refused, and stays there', async () => {
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => ((init.headers as Record<string, string>).Authorization === 'Bearer sa-token'
      ? json({ error: { status: 'PERMISSION_DENIED' } }, 403)
      : json({ rows: [{ keys: ['2026-12-07'], clicks: 1 }] })))
    const client = createGoogleClient({ sources: [source('service_account', 'sa-token'), source('connected_account', 'user-token')], fetch: fetcher as unknown as typeof fetch })
    expect(await client.searchAnalytics('p', { startDate: 'a', endDate: 'b', dimensions: ['date'] })).toHaveLength(1)
    expect(client.activeSource()).toBe('connected_account')
    await client.searchAnalytics('p', { startDate: 'a', endDate: 'b', dimensions: ['date'] })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('moves on when the service account gets no token at all, and reports the last error when every credential fails', async () => {
    const fetcher = vi.fn(async () => json({ error: { status: 'PERMISSION_DENIED' } }, 403))
    const client = createGoogleClient({ sources: [source('service_account', new GoogleApiError('token', 400, 'invalid_grant')), source('connected_account', 'user-token')], fetch: fetcher as unknown as typeof fetch })
    await expect(client.inspectUrl('p', 'https://example.com/')).rejects.toMatchObject({ api: 'url_inspection', status: 403 })
    expect(client.activeSource()).toBe('connected_account')
  })

  it('does not switch on errors that are not about the credential', async () => {
    const fetcher = vi.fn(async () => json({ error: { status: 'RESOURCE_EXHAUSTED' } }, 429))
    const client = createGoogleClient({ sources: [source('service_account', 'sa-token'), source('connected_account', 'user-token')], fetch: fetcher as unknown as typeof fetch })
    await expect(client.inspectUrl('p', 'u')).rejects.toMatchObject({ status: 429 })
    expect(client.activeSource()).toBe('service_account')
  })

  it('caches the connected account’s access token for its lifetime', async () => {
    const refresh = vi.fn(async () => ({ accessToken: 'user-token', expiresIn: 3600 }))
    let now = NOW
    const connected = refreshingSource('connected_account', refresh, { now: () => now })
    await connected.accessToken()
    await connected.accessToken()
    expect(refresh).toHaveBeenCalledTimes(1)
    now += 3600_000
    await connected.accessToken()
    expect(refresh).toHaveBeenCalledTimes(2)
  })
})

describe('daily refresh with a connected Google account', () => {
  const oauth = googleOAuthConfig(ENV)!
  const config = { account: null, property: 'sc-domain:example.com', pageSpeedKey: null }

  function repository(connection: { sealedRefreshToken: string } | null) {
    return {
      syncStates: vi.fn(async () => [{ kind: 'pagespeed', lastRunAt: new Date(NOW).toISOString(), lastOkAt: null, lastError: null }]),
      recordSync: vi.fn(async () => undefined),
      saveSearchRows: vi.fn(async (rows: unknown[]) => rows.length),
      earliestSearchDay: vi.fn(async (): Promise<string | null> => '2026-06-01'),
      addressesToInspect: vi.fn(async () => [] as string[]),
      saveInspection: vi.fn(async () => undefined),
      savePageSpeed: vi.fn(async () => undefined),
      googleConnection: vi.fn(async () => (connection ? { ...connection, property: 'sc-domain:example.com' } : null)),
      recordGoogleConnectionUse: vi.fn(async () => undefined),
    }
  }
  type Repo = Parameters<typeof runSeoSyncIfDue>[0]['repository']
  const addresses = async () => ['https://example.com/']

  it('uses the connected account when there is no service account, and records that it worked', async () => {
    const repo = repository({ sealedRefreshToken: sealRefreshToken(oauth.tokenKey, REFRESH) })
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://oauth2.googleapis.com/token') {
        expect(new URLSearchParams(String(init?.body)).get('refresh_token')).toBe(REFRESH)
        return json({ access_token: 'user-token', expires_in: 3600 })
      }
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer user-token')
      return json({ rows: [] })
    })
    const result = await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config, oauth, repository: repo as unknown as Repo, now: NOW, fetch: fetcher as unknown as typeof fetch })
    expect(result.ran).toEqual(['search', 'inspection'])
    expect(repo.recordSync).toHaveBeenCalledWith('search', null)
    expect(repo.recordGoogleConnectionUse).toHaveBeenCalledWith(null)
  })

  it('marks errors from the connected account, so the dashboard asks to connect again', async () => {
    const repo = repository({ sealedRefreshToken: sealRefreshToken(oauth.tokenKey, REFRESH) })
    const fetcher = vi.fn(async () => json({ error: 'invalid_grant' }, 400))
    await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config, oauth, repository: repo as unknown as Repo, now: NOW, fetch: fetcher as unknown as typeof fetch })
    expect(repo.recordSync).toHaveBeenCalledWith('search', `google_token_400${CONNECTED_SUFFIX}`)
    expect(repo.recordGoogleConnectionUse).toHaveBeenCalledWith('google_token_400')
    expect(syncNotices([{ kind: 'search', lastRunAt: null, lastOkAt: null, lastError: `google_token_400${CONNECTED_SUFFIX}` }])[0]).toContain('Connect Google account')
  })

  it('skips a token sealed under another key, and does nothing without any credential', async () => {
    const repo = repository({ sealedRefreshToken: sealRefreshToken(deriveTokenKey('z'.repeat(40))!, REFRESH) })
    const fetcher = vi.fn()
    expect(await runSeoSyncIfDue({ addresses, pageSpeedAddresses: addresses, config, oauth, repository: repo as unknown as Repo, now: NOW, fetch: fetcher as unknown as typeof fetch }))
      .toEqual({ ran: [], skipped: 'not_connected' })
    expect(repo.recordGoogleConnectionUse).toHaveBeenCalledWith('token_unreadable')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('does nothing while every Google parameter still holds the SSM placeholder', async () => {
    const placeholders = {
      GOOGLE_SEO_OAUTH_CLIENT_ID: SSM_PLACEHOLDER,
      GOOGLE_SEO_OAUTH_CLIENT_SECRET: SSM_PLACEHOLDER,
      GOOGLE_SEO_TOKEN_KEY: SSM_PLACEHOLDER,
      GOOGLE_SEO_SERVICE_ACCOUNT_JSON: SSM_PLACEHOLDER,
      GOOGLE_PAGESPEED_API_KEY: SSM_PLACEHOLDER,
      GOOGLE_SEARCH_CONSOLE_PROPERTY: 'sc-domain:example.com',
    }
    const repo = repository({ sealedRefreshToken: sealRefreshToken(oauth.tokenKey, REFRESH) })
    const fetcher = vi.fn()
    expect(await runSeoSyncIfDue({
      addresses,
      pageSpeedAddresses: addresses,
      config: googleSeoConfig(placeholders),
      oauth: googleOAuthConfig(placeholders),
      repository: repo as unknown as Repo,
      now: NOW,
      fetch: fetcher as unknown as typeof fetch,
    })).toEqual({ ran: [], skipped: 'not_connected' })
    expect(fetcher).not.toHaveBeenCalled()
    expect(repo.googleConnection).not.toHaveBeenCalled()
  })
})
