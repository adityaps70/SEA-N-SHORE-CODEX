import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  follow: {
    get: vi.fn(async () => Response.json({ tag: 'sire', following: false, followers: 0, posts: 0 })),
    set: vi.fn(async () => Response.json({ tag: 'sire', following: true, followers: 1, posts: 0 })),
  },
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-hashtag-follow', () => ({ mobileHashtagFollow: mocks.follow }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const params = { params: Promise.resolve({ tag: 'sire' }) }
const request = (method = 'GET') => new Request('https://seanshore.example/api/mobile/v1/hashtags/sire/follow', { method, headers: { authorization: 'Bearer t' } })

async function route() {
  const path = './route'
  return await import(path) as Record<string, Route | undefined>
}

describe('mobile hashtag follow route (G2)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offers only GET and POST', async () => {
    expect(Object.keys(await route()).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(['GET', 'POST'])
  })

  it('refuses a request without a signed-in member (401) before reading or changing a follow', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const r = await route()
    expect((await r.GET!(request(), params)).status).toBe(401)
    expect((await r.POST!(request('POST'), params)).status).toBe(401)
    expect(mocks.follow.get).not.toHaveBeenCalled()
    expect(mocks.follow.set).not.toHaveBeenCalled()
  })

  it('passes the member, the tag and the request on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const r = await route()
    await r.GET!(request(), params)
    expect(mocks.follow.get).toHaveBeenCalledWith(USER, 'sire')
    const post = request('POST')
    await r.POST!(post, params)
    expect(mocks.follow.set).toHaveBeenCalledWith(USER, 'sire', post)
  })
})
