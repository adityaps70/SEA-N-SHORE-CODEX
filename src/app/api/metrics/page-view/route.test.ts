import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  dayKey: vi.fn(async () => 'k'.repeat(48)),
  record: vi.fn(async () => undefined),
}))

vi.mock('@/features/site-visits/repository', () => ({ siteVisitsRepository: { dayKey: mocks.dayKey, record: mocks.record } }))

import { POST } from './route'

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
let ipCounter = 0

function view(body: unknown, headers: Record<string, string> = {}) {
  ipCounter += 1
  return new Request('https://seanshore.in/api/metrics/page-view', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: {
      'user-agent': CHROME,
      'x-forwarded-for': `198.51.100.${ipCounter % 250}, 10.0.0.1`,
      'sec-fetch-site': 'same-origin',
      ...headers,
    },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://seanshore.in')
})

describe('POST /api/metrics/page-view (SEO round 1, item 9)', () => {
  it('counts a view without keeping the IP address', async () => {
    const response = await POST(view({ p: '/jobs', r: 'https://www.google.com/' }, { 'cloudfront-viewer-country': 'IN' }))
    expect(response.status).toBe(204)
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ path: '/jobs', source: 'google.com', country: 'IN', device: 'desktop', member: false }))
    const visit = (mocks.record.mock.calls[0] as unknown as [Record<string, unknown>])[0]
    expect(visit.visitor).toMatch(/^[0-9a-f]{20}$/)
    expect(JSON.stringify(visit)).not.toContain('198.51.100')
  })

  it('marks signed-in visits without reading who it is', async () => {
    await POST(view({ p: '/settings', r: '' }, { cookie: 'sns_cognito_refresh=abc; other=1' }))
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ path: '(signed-in pages)', member: true, source: 'direct' }))
  })

  it('ignores robots, admin pages and requests from other sites', async () => {
    expect((await POST(view({ p: '/jobs' }, { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' }))).status).toBe(204)
    expect((await POST(view({ p: '/admin/guides' }))).status).toBe(204)
    expect((await POST(view({ p: '/jobs' }, { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }))).status).toBe(403)
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('refuses a malformed body', async () => {
    expect((await POST(view('not json'))).status).toBe(400)
    expect((await POST(view('x'.repeat(5000)))).status).toBe(400)
  })

  it('never fails the page when counting fails', async () => {
    mocks.record.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: '42P01' }))
    expect((await POST(view({ p: '/' }))).status).toBe(204)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mocks.record.mockRejectedValueOnce(new Error('db down'))
    expect((await POST(view({ p: '/' }))).status).toBe(204)
    expect(error).toHaveBeenCalledWith('[page_view_record_failed]', { code: null })
    error.mockRestore()
  })
})
