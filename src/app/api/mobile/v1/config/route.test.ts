import { describe, expect, it, vi } from 'vitest'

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
})
