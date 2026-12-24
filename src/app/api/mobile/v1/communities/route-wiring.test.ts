import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  list: vi.fn(async () => Response.json({ view: 'discover' })),
  detail: vi.fn(async () => Response.json({ community: null })),
  posts: vi.fn(async () => Response.json({ posts: [], next: null })),
  join: vi.fn(async () => Response.json({ status: 'active' })),
  leave: vi.fn(async () => Response.json({ status: null })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-communities', () => ({
  mobileCommunities: { list: mocks.list, detail: mocks.detail, posts: mocks.posts, join: mocks.join, leave: mocks.leave },
}))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>

async function routes() {
  const paths = { list: './route', detail: './[slug]/route', posts: './[slug]/posts/route', join: './[slug]/join/route', leave: './[slug]/leave/route' }
  return {
    list: await import(paths.list) as Module,
    detail: await import(paths.detail) as Module,
    posts: await import(paths.posts) as Module,
    join: await import(paths.join) as Module,
    leave: await import(paths.leave) as Module,
  }
}

const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const params = { params: Promise.resolve({ slug: 'deck-officers' }) }
const methods = (module: Record<string, unknown>) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile community routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const all = await routes()
    expect(methods(all.list)).toEqual(['GET'])
    expect(methods(all.detail)).toEqual(['GET'])
    expect(methods(all.posts)).toEqual(['GET'])
    expect(methods(all.join)).toEqual(['POST'])
    expect(methods(all.leave)).toEqual(['POST'])
  })

  it('refuse a request without a signed-in member (401) before reading or changing anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const all = await routes()
    expect((await all.list.GET!(request('communities'), undefined)).status).toBe(401)
    expect((await all.detail.GET!(request('communities/deck-officers'), params)).status).toBe(401)
    expect((await all.posts.GET!(request('communities/deck-officers/posts'), params)).status).toBe(401)
    expect((await all.join.POST!(request('communities/deck-officers/join', 'POST'), params)).status).toBe(401)
    expect((await all.leave.POST!(request('communities/deck-officers/leave', 'POST'), params)).status).toBe(401)
    for (const handler of [mocks.list, mocks.detail, mocks.posts, mocks.join, mocks.leave]) expect(handler).not.toHaveBeenCalled()
  })

  it('pass the member, the slug and the request on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    const listRequest = request('communities?view=mine')
    expect((await all.list.GET!(listRequest, undefined)).status).toBe(200)
    expect(mocks.list).toHaveBeenCalledWith(USER, listRequest)
    expect((await all.detail.GET!(request('communities/deck-officers'), params)).status).toBe(200)
    expect(mocks.detail).toHaveBeenCalledWith(USER, 'deck-officers')
    const postsRequest = request('communities/deck-officers/posts')
    expect((await all.posts.GET!(postsRequest, params)).status).toBe(200)
    expect(mocks.posts).toHaveBeenCalledWith(USER, 'deck-officers', postsRequest)
    expect((await all.join.POST!(request('communities/deck-officers/join', 'POST'), params)).status).toBe(200)
    expect(mocks.join).toHaveBeenCalledWith(USER, 'deck-officers')
    expect((await all.leave.POST!(request('communities/deck-officers/leave', 'POST'), params)).status).toBe(200)
    expect(mocks.leave).toHaveBeenCalledWith(USER, 'deck-officers')
  })
})
