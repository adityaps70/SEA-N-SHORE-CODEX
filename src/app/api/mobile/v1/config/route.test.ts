import { afterEach, describe, expect, it, vi } from 'vitest'
import { mobileSignInConfig } from '@/features/mobile-api/config'

vi.mock('@/lib/site-url', () => ({ siteOrigin: () => 'https://seanshore.net' }))

describe('GET /api/mobile/v1/config', () => {
  it('returns public start-up settings without signing in', async () => {
    const routePath = './route'
    const { GET } = await import(routePath) as { GET: () => Promise<Response> }

    const response = await GET()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('public, max-age=300')

    const payload = await response.json() as Record<string, unknown>
    expect(payload).toMatchObject({
      apiVersion: 1,
      minimumAppVersion: { ios: '1.0.0', android: '1.0.0' },
      links: {
        terms: 'https://seanshore.net/terms',
        privacy: 'https://seanshore.net/privacy',
        refunds: 'https://seanshore.net/refunds',
        help: 'https://seanshore.net/help',
        contact: 'https://seanshore.net/contact',
      },
      support: { email: 'info@beaufortmarine.in', phone: '+918591463321' },
      operator: 'Beaufort Marine Services LLP',
    })
  })

  it('never mentions plans, prices or upgrades (App Store 3.1.1 outside the US)', async () => {
    const routePath = './route'
    const { GET } = await import(routePath) as { GET: () => Promise<Response> }
    const text = JSON.stringify(await (await GET()).json())

    expect(text).not.toMatch(/pricing|plans|upgrade|billing|checkout/i)
  })

  afterEach(() => vi.unstubAllEnvs())

  it('gives the app its sign-in domain from the server settings, never built into the app', async () => {
    vi.stubEnv('AWS_COGNITO_DOMAIN', 'auth.seanshore.net')
    vi.stubEnv('AWS_COGNITO_GOOGLE_ENABLED', 'true')
    vi.stubEnv('AWS_COGNITO_MOBILE_CLIENT_ID', 'abcdefghijklmnopqrstuvwxyz')
    const routePath = './route'
    const { GET } = await import(routePath) as { GET: () => Promise<Response> }
    const payload = await (await GET()).json() as Record<string, unknown>

    expect(payload.signIn).toEqual({
      google: { domain: 'auth.seanshore.net', clientId: 'abcdefghijklmnopqrstuvwxyz', redirectUri: 'net.seanshore.app://auth/callback' },
    })
  })
})

describe('mobileSignInConfig', () => {
  const ready = { AWS_COGNITO_DOMAIN: 'auth.seanshore.net', AWS_COGNITO_GOOGLE_ENABLED: 'true', AWS_COGNITO_MOBILE_CLIENT_ID: 'abcdefghijklmnopqrstuvwxyz' }

  it('offers Google only when the domain, Google and the app client are all set', () => {
    expect(mobileSignInConfig(ready).google).not.toBeNull()
    expect(mobileSignInConfig({ ...ready, AWS_COGNITO_GOOGLE_ENABLED: 'false' }).google).toBeNull()
    expect(mobileSignInConfig({ ...ready, AWS_COGNITO_DOMAIN: undefined }).google).toBeNull()
    expect(mobileSignInConfig({ ...ready, AWS_COGNITO_MOBILE_CLIENT_ID: undefined }).google).toBeNull()
  })

  it('accepts only a bare host name for the domain', () => {
    expect(mobileSignInConfig({ ...ready, AWS_COGNITO_DOMAIN: ' Auth.SeaNShore.net ' }).google?.domain).toBe('auth.seanshore.net')
    for (const bad of ['https://auth.seanshore.net', 'auth.seanshore.net/path', 'auth.seanshore.net:443', 'user@auth.seanshore.net', 'localhost', '']) {
      expect(mobileSignInConfig({ ...ready, AWS_COGNITO_DOMAIN: bad }).google, bad).toBeNull()
    }
  })
})
