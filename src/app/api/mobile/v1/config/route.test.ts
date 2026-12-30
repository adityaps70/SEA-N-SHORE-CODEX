import { generateKeyPairSync } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mobileFeedMediaConfig, mobileSignInConfig } from '@/features/mobile-api/config'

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
      // The app view: the same pages with no site header or footer and no link to a page that sells. `refunds` is kept
      // as the website page for older apps.
      links: {
        terms: 'https://seanshore.net/app-view/terms',
        privacy: 'https://seanshore.net/app-view/privacy',
        refunds: 'https://seanshore.net/refunds',
        copyright: 'https://seanshore.net/app-view/copyright',
        help: 'https://seanshore.net/app-view/help',
        contact: 'https://seanshore.net/app-view/contact',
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
      google: {
        domain: 'auth.seanshore.net',
        clientId: 'abcdefghijklmnopqrstuvwxyz',
        redirectUri: 'net.seanshore.app://auth/callback',
        redirectUris: ['net.seanshore.app://auth/callback', 'net.seanshore.app.preview://auth/callback'],
      },
      apple: false,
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

describe('mobileSignInConfig: Sign in with Apple', () => {
  // A throwaway P-256 key, made for this test only.
  const pem = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const ready = {
    AWS_COGNITO_MOBILE_CLIENT_ID: 'abcdefghijklmnopqrstuvwxyz',
    APPLE_TEAM_ID: 'ABCDE12345',
    APPLE_SIGN_IN_KEY_ID: 'KEY1234567',
    APPLE_SIGN_IN_PRIVATE_KEY: pem,
    APPLE_SIGN_IN_PROOF_KEY: 'p'.repeat(40),
  }

  it('offers Apple only when every Apple setting and the app client are set', () => {
    expect(mobileSignInConfig(ready).apple).toBe(true)
    for (const name of Object.keys(ready) as Array<keyof typeof ready>) {
      expect(mobileSignInConfig({ ...ready, [name]: undefined }).apple, name).toBe(false)
    }
  })

  it('treats the SSM placeholder, a short proof key or a key that is not P-256 as not set', () => {
    expect(mobileSignInConfig({ ...ready, APPLE_SIGN_IN_PRIVATE_KEY: 'set-in-aws-console' }).apple).toBe(false)
    expect(mobileSignInConfig({ ...ready, APPLE_SIGN_IN_PROOF_KEY: 'p'.repeat(20) }).apple).toBe(false)
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    expect(mobileSignInConfig({ ...ready, APPLE_SIGN_IN_PRIVATE_KEY: rsa }).apple).toBe(false)
  })
})

describe('feedMedia: which videos the app’s composer accepts (Dec 2026)', () => {
  afterEach(() => vi.unstubAllEnvs())
  const MB = 1024 * 1024

  it('switch off: today’s rules and the website composer’s own words (MP4 or WebM, 100 MB, 3 minutes)', async () => {
    const routePath = './route'
    const { GET } = await import(routePath) as { GET: () => Promise<Response> }
    const payload = await (await GET()).json() as Record<string, unknown>
    expect(payload.feedMedia).toEqual({
      videoHint: 'Up to 10 photos · MP4 or WebM video, up to 100 MB',
      videoTypes: ['video/mp4', 'video/webm'],
      videoMaxBytes: 100 * MB,
      convertedVideoMaxBytes: null,
      videoMaxSeconds: 180,
    })
  })

  it('switch on: adds iPhone videos (MOV) up to 200 MB, with the same hint as the website', async () => {
    vi.stubEnv('FEED_VIDEO_CONVERSION_ENABLED', 'true')
    const routePath = './route'
    const { GET } = await import(routePath) as { GET: () => Promise<Response> }
    const payload = await (await GET()).json() as Record<string, unknown>
    expect(payload.feedMedia).toEqual({
      videoHint: 'Up to 10 photos · MP4 or WebM video up to 100 MB · iPhone (MOV) video up to 200 MB · videos up to 3 minutes',
      videoTypes: ['video/mp4', 'video/webm', 'video/quicktime'],
      videoMaxBytes: 100 * MB,
      convertedVideoMaxBytes: 200 * MB,
      videoMaxSeconds: 180,
    })
    expect(mobileFeedMediaConfig({ FEED_VIDEO_CONVERSION_ENABLED: 'false' }).convertedVideoMaxBytes).toBeNull()
  })
})
