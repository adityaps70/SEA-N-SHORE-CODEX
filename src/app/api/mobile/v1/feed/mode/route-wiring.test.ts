import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  setMode: vi.fn(async () => Response.json({ mode: 'top' })),
  home: vi.fn(async () => Response.json({ posts: [], next: null, caughtUp: true, mode: 'top', modeSwitch: true })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-feed-mode', () => ({ mobileFeedMode: { setMode: mocks.setMode } }))
vi.mock('@/features/mobile-api/production-feed', () => ({ mobileFeed: { home: mocks.home } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>

async function routes() {
  const paths = { mode: './route', feed: '../route' }
  return {
    mode: await import(paths.mode) as Record<string, Route | undefined>,
    feed: await import(paths.feed) as Record<string, Route | undefined>,
  }
}

const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const methods = (route: Record<string, unknown>) => Object.keys(route).filter((key) => /^[A-Z]+$/.test(key)).sort()

describe('mobile feed mode route', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offers only POST /feed/mode, next to GET /feed', async () => {
    const { mode, feed } = await routes()
    expect(methods(mode)).toEqual(['POST'])
    expect(methods(feed)).toEqual(['GET'])
  })

  it('refuses a request without a signed-in member (401) before saving anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const { mode } = await routes()
    expect((await mode.POST!(request('feed/mode', 'POST'), undefined)).status).toBe(401)
    expect(mocks.setMode).not.toHaveBeenCalled()
  })

  it('saves for the bearer member', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const { mode } = await routes()
    expect((await mode.POST!(request('feed/mode', 'POST'), undefined)).status).toBe(200)
    expect(mocks.setMode).toHaveBeenCalledWith(USER, expect.any(Request))
  })
})
