import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  cookie: { value: 'state-1' as string | undefined },
  deleteCookie: vi.fn(),
  exchange: vi.fn(),
  permission: vi.fn(),
  revoke: vi.fn(async () => true),
  save: vi.fn(async () => undefined),
  audit: vi.fn(async () => undefined),
}))

vi.mock('@/features/admin/access', () => ({ requirePlatformAdministratorUser: mocks.admin }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (mocks.cookie.value ? { value: mocks.cookie.value } : undefined), delete: mocks.deleteCookie }),
}))
vi.mock('@/features/seo-dashboard/google-connection', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/seo-dashboard/google-connection')>(),
  exchangeAuthorizationCode: mocks.exchange,
  searchConsolePermission: mocks.permission,
  revokeRefreshToken: mocks.revoke,
}))
vi.mock('@/features/seo-dashboard/repository', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/seo-dashboard/repository')>(),
  seoDashboardRepository: { saveGoogleConnection: mocks.save, audit: mocks.audit },
}))

import { deriveTokenKey, unsealRefreshToken } from '@/features/seo-dashboard/google-connection'
import { SeoTablesUnavailableError } from '@/features/seo-dashboard/repository'
import { GET } from './route'

const SECRET = 'k'.repeat(40)
const REFRESH = '1//refresh-token-value'
const call = (query: string) => GET(new Request(`https://example.com/api/admin/seo/google/callback?${query}`))
const outcome = (response: Response) => new URL(response.headers.get('location')!).searchParams.get('google')

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://example.com')
  vi.stubEnv('GOOGLE_SEO_OAUTH_CLIENT_ID', 'client-id')
  vi.stubEnv('GOOGLE_SEO_OAUTH_CLIENT_SECRET', 'client-secret')
  vi.stubEnv('GOOGLE_SEO_TOKEN_KEY', SECRET)
  vi.stubEnv('GOOGLE_SEARCH_CONSOLE_PROPERTY', 'sc-domain:example.com')
  mocks.cookie.value = 'state-1'
  mocks.admin.mockResolvedValue({ id: 'admin-1' })
  mocks.exchange.mockResolvedValue({ accessToken: 'access', refreshToken: REFRESH, scopeGranted: true })
  mocks.permission.mockResolvedValue('siteOwner')
})

describe('GET /api/admin/seo/google/callback (SEO round 1, item 10 fallback)', () => {
  it('saves the sealed refresh token for a platform administrator and goes back to Admin › SEO', async () => {
    const response = await call('state=state-1&code=code-1')
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('https://example.com/admin/seo?google=connected')
    expect(mocks.exchange).toHaveBeenCalledWith(expect.objectContaining({ code: 'code-1', redirectUri: 'https://example.com/api/admin/seo/google/callback' }))
    expect(mocks.permission).toHaveBeenCalledWith({ accessToken: 'access', property: 'sc-domain:example.com' })
    const saved = (mocks.save.mock.calls[0] as unknown as [{ sealedRefreshToken: string; property: string; permissionLevel: string; connectedBy: string }])[0]
    expect(saved).toMatchObject({ property: 'sc-domain:example.com', permissionLevel: 'siteOwner', connectedBy: 'admin-1' })
    expect(saved.sealedRefreshToken).not.toContain(REFRESH)
    expect(unsealRefreshToken(deriveTokenKey(SECRET)!, saved.sealedRefreshToken)).toBe(REFRESH)
    expect(mocks.audit).toHaveBeenCalledWith('admin-1', 'seo.google_connected', { property: 'sc-domain:example.com', permission: 'siteOwner' })
    expect(mocks.deleteCookie).toHaveBeenCalledWith({ name: 'sns_seo_google_state', path: '/api/admin/seo/google/callback' })
  })

  it('refuses anyone who is not a platform administrator', async () => {
    mocks.admin.mockRejectedValue(new Error('admin_forbidden'))
    expect(outcome(await call('state=state-1&code=code-1'))).toBe('forbidden')
    expect(mocks.exchange).not.toHaveBeenCalled()
  })

  it('refuses a missing or different state, and a cancelled sign-in', async () => {
    expect(outcome(await call('state=other&code=code-1'))).toBe('state_mismatch')
    mocks.cookie.value = undefined
    expect(outcome(await call('state=state-1&code=code-1'))).toBe('state_mismatch')
    mocks.cookie.value = 'state-1'
    expect(outcome(await call('state=state-1&error=access_denied'))).toBe('denied')
    expect(mocks.exchange).not.toHaveBeenCalled()
  })

  it('keeps nothing (and revokes the token) when the scope or the property is missing', async () => {
    mocks.exchange.mockResolvedValueOnce({ accessToken: 'access', refreshToken: REFRESH, scopeGranted: false })
    expect(outcome(await call('state=state-1&code=c'))).toBe('scope_missing')
    mocks.permission.mockResolvedValueOnce(null)
    expect(outcome(await call('state=state-1&code=c'))).toBe('no_access')
    mocks.exchange.mockResolvedValueOnce({ accessToken: 'access', refreshToken: null, scopeGranted: true })
    expect(outcome(await call('state=state-1&code=c'))).toBe('no_refresh_token')
    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.revoke).toHaveBeenCalledTimes(2)
  })

  it('explains a missing table or server setup, and never logs a token', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mocks.save.mockRejectedValueOnce(new SeoTablesUnavailableError())
    expect(outcome(await call('state=state-1&code=c'))).toBe('table_missing')
    expect(mocks.revoke).toHaveBeenCalledWith({ refreshToken: REFRESH })
    mocks.exchange.mockRejectedValueOnce(Object.assign(new Error('google_token_400'), { status: 400 }))
    expect(outcome(await call('state=state-1&code=c'))).toBe('failed')
    expect(JSON.stringify(error.mock.calls)).not.toContain(REFRESH)
    vi.stubEnv('GOOGLE_SEO_TOKEN_KEY', '')
    expect(outcome(await call('state=state-1&code=c'))).toBe('not_configured')
    error.mockRestore()
  })
})
