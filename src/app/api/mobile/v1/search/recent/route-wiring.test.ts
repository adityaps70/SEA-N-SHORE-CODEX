import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  recent: {
    list: vi.fn(async () => Response.json({ searches: [] })),
    record: vi.fn(async () => Response.json({ recorded: true })),
    clear: vi.fn(async () => Response.json({ cleared: true })),
  },
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-recent-searches', () => ({ mobileRecentSearches: mocks.recent }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (method = 'GET') => new Request('https://seanshore.example/api/mobile/v1/search/recent', { method, headers: { authorization: 'Bearer t' } })

async function route() {
  const path = './route'
  return await import(path) as Record<string, Route | undefined>
}

describe('mobile recent searches route', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offers only GET, POST and DELETE', async () => {
    expect(Object.keys(await route()).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(['DELETE', 'GET', 'POST'])
  })

  it('refuses a request without a signed-in member (401) before reading, recording or clearing', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const r = await route()
    for (const method of ['GET', 'POST', 'DELETE'] as const) expect((await r[method]!(request(method), undefined)).status).toBe(401)
    for (const handler of Object.values(mocks.recent)) expect(handler).not.toHaveBeenCalled()
  })

  it('passes the member and the request on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const r = await route()
    await r.GET!(request(), undefined)
    expect(mocks.recent.list).toHaveBeenCalledWith(USER)
    const post = request('POST')
    await r.POST!(post, undefined)
    expect(mocks.recent.record).toHaveBeenCalledWith(USER, post)
    await r.DELETE!(request('DELETE'), undefined)
    expect(mocks.recent.clear).toHaveBeenCalledWith(USER)
  })
})
