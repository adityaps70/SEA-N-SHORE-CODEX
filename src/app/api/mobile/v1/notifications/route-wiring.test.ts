import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  list: vi.fn(async () => Response.json({ notifications: [], unreadCount: 0 })),
  markRead: vi.fn(async () => Response.json({ unreadCount: 0 })),
  remove: vi.fn(async () => Response.json({ deleted: 1, unreadCount: 0 })),
  post: vi.fn(async () => Response.json({ post: {} })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-notifications', () => ({ mobileNotifications: { list: mocks.list, markRead: mocks.markRead, remove: mocks.remove } }))
vi.mock('@/features/mobile-api/production-feed', () => ({ mobileFeed: { post: mocks.post } }))
// GET /posts/:id shares its route file with DELETE (the post menu, batch 1).
vi.mock('@/features/mobile-api/production-post-menu', () => ({ mobilePostMenu: { remove: vi.fn() } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const POST_ID = '00000000-0000-4000-8000-0000000000a1'
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })

async function routes() {
  const paths = { list: './route', read: './read/route', remove: './delete/route', post: '../posts/[id]/route' }
  return {
    list: await import(paths.list) as Record<string, Route | undefined>,
    read: await import(paths.read) as Record<string, Route | undefined>,
    remove: await import(paths.remove) as Record<string, Route | undefined>,
    post: await import(paths.post) as Record<string, Route | undefined>,
  }
}
const methods = (route: Record<string, unknown>) => Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile notification and post routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods, and only to a signed-in member', async () => {
    const all = await routes()
    expect(methods(all.list)).toEqual(['GET'])
    expect(methods(all.read)).toEqual(['POST'])
    expect(methods(all.remove)).toEqual(['POST'])
    expect(methods(all.post).sort()).toEqual(['DELETE', 'GET'])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await all.list.GET!(request('notifications'), undefined)).status).toBe(401)
    expect((await all.read.POST!(request('notifications/read', 'POST'), undefined)).status).toBe(401)
    expect((await all.remove.POST!(request('notifications/delete', 'POST'), undefined)).status).toBe(401)
    expect((await all.post.GET!(request(`posts/${POST_ID}`), { params: Promise.resolve({ id: POST_ID }) })).status).toBe(401)
    for (const fn of [mocks.list, mocks.markRead, mocks.remove, mocks.post]) expect(fn).not.toHaveBeenCalled()
  })

  it('pass the member (and the post id) through', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    const list = request('notifications?filter=mentions')
    await all.list.GET!(list, undefined)
    // Batch 3: the request goes too, for the website's filter chip (?filter=).
    expect(mocks.list).toHaveBeenCalledWith(USER, list)
    await all.read.POST!(request('notifications/read', 'POST'), undefined)
    expect(mocks.markRead).toHaveBeenCalledWith(USER, expect.any(Request))
    // H3: delete takes the member and the request ({ ids }).
    const remove = request('notifications/delete', 'POST')
    await all.remove.POST!(remove, undefined)
    expect(mocks.remove).toHaveBeenCalledWith(USER, remove)
    await all.post.GET!(request(`posts/${POST_ID}`), { params: Promise.resolve({ id: POST_ID }) })
    expect(mocks.post).toHaveBeenCalledWith(USER, POST_ID)
  })
})
