import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ admin: vi.fn(), set: vi.fn() }))

vi.mock('@/features/admin/access', () => ({ requirePlatformAdministratorUser: mocks.admin }))
vi.mock('next/headers', () => ({ cookies: async () => ({ set: mocks.set }) }))

import { GET } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://example.com')
  vi.stubEnv('GOOGLE_SEO_OAUTH_CLIENT_ID', 'client-id')
  vi.stubEnv('GOOGLE_SEO_OAUTH_CLIENT_SECRET', 'client-secret')
  vi.stubEnv('GOOGLE_SEO_TOKEN_KEY', 'k'.repeat(40))
  mocks.admin.mockResolvedValue({ id: 'admin-1' })
})

describe('GET /api/admin/seo/google/start (SEO round 1, item 10 fallback)', () => {
  it('sends a platform administrator to Google with a one-time state kept in a cookie only the callback reads', async () => {
    const response = await GET()
    expect(response.status).toBe(303)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const location = new URL(response.headers.get('location')!)
    expect(location.origin).toBe('https://accounts.google.com')
    expect(location.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/webmasters.readonly')
    expect(location.searchParams.get('access_type')).toBe('offline')
    expect(location.searchParams.get('redirect_uri')).toBe('https://example.com/api/admin/seo/google/callback')
    const [name, value, options] = mocks.set.mock.calls[0] as [string, string, Record<string, unknown>]
    expect(name).toBe('sns_seo_google_state')
    expect(value).toBe(location.searchParams.get('state'))
    expect(value.length).toBeGreaterThanOrEqual(40)
    expect(options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/api/admin/seo/google/callback', maxAge: 600 })
  })

  it('refuses anyone else, and explains when the server is not set up', async () => {
    mocks.admin.mockRejectedValueOnce(new Error('admin_forbidden'))
    expect((await GET()).headers.get('location')).toBe('https://example.com/admin/seo?google=forbidden')
    vi.stubEnv('GOOGLE_SEO_OAUTH_CLIENT_SECRET', '')
    expect((await GET()).headers.get('location')).toBe('https://example.com/admin/seo?google=not_configured')
    expect(mocks.set).not.toHaveBeenCalled()
  })
})
