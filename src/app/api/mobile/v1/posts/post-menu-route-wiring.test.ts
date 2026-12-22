import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  posts: vi.fn(async () => Response.json({ post: {} })),
  remove: vi.fn(async () => Response.json({ deleted: true })),
  restore: vi.fn(async () => Response.json({ restored: true })),
  save: vi.fn(async () => Response.json({ saved: true })),
  hide: vi.fn(async () => Response.json({ hidden: true })),
  mute: vi.fn(async () => Response.json({ muted: true, target: 'member' })),
  saved: vi.fn(async () => Response.json({ posts: [] })),
  post: vi.fn(async () => Response.json({ post: {} })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-post-menu', () => ({
  mobilePostMenu: { posts: mocks.posts, remove: mocks.remove, restore: mocks.restore, save: mocks.save, hide: mocks.hide, mute: mocks.mute, saved: mocks.saved },
}))
vi.mock('@/features/mobile-api/production-feed', () => ({ mobileFeed: { post: mocks.post } }))
// POST /posts also takes reposts ({ action: 'repost' }); messages/share-recipients/route-wiring.test.ts covers them.
vi.mock('@/features/mobile-api/production-share', () => ({ mobileShare: { repost: vi.fn(), sendPost: vi.fn(), recipients: vi.fn() } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const POST_ID = '00000000-0000-4000-8000-0000000000a1'
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>

async function routes() {
  const paths = { posts: './route', post: './[id]/route', restore: './[id]/restore/route', save: './[id]/save/route', hide: './[id]/hide/route', mute: './[id]/mute/route', saved: './saved/route' }
  return {
    posts: await import(paths.posts) as Module,
    post: await import(paths.post) as Module,
    restore: await import(paths.restore) as Module,
    save: await import(paths.save) as Module,
    hide: await import(paths.hide) as Module,
    mute: await import(paths.mute) as Module,
    saved: await import(paths.saved) as Module,
  }
}

const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const methods = (module: Module) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key)).sort()

describe('mobile post menu routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const all = await routes()
    expect(methods(all.posts)).toEqual(['POST'])
    expect(methods(all.post)).toEqual(['DELETE', 'GET'])
    for (const route of [all.restore, all.save, all.hide, all.mute]) expect(methods(route)).toEqual(['POST'])
    expect(methods(all.saved)).toEqual(['GET'])
  })

  it('refuse a request without a signed-in member (401) before touching any post', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const all = await routes()
    for (const response of [
      await all.posts.POST!(request('posts', 'POST'), undefined),
      await all.post.DELETE!(request(`posts/${POST_ID}`, 'DELETE'), params(POST_ID)),
      await all.restore.POST!(request(`posts/${POST_ID}/restore`, 'POST'), params(POST_ID)),
      await all.save.POST!(request(`posts/${POST_ID}/save`, 'POST'), params(POST_ID)),
      await all.hide.POST!(request(`posts/${POST_ID}/hide`, 'POST'), params(POST_ID)),
      await all.mute.POST!(request(`posts/${POST_ID}/mute`, 'POST'), params(POST_ID)),
      await all.saved.GET!(request('posts/saved'), undefined),
    ]) expect(response.status).toBe(401)
    for (const fn of [mocks.posts, mocks.remove, mocks.restore, mocks.save, mocks.hide, mocks.mute, mocks.saved]) expect(fn).not.toHaveBeenCalled()
  })

  it('pass the member, the path id and the request to the post menu', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    const edit = request('posts', 'POST')
    expect((await all.posts.POST!(edit, undefined)).status).toBe(200)
    expect(mocks.posts).toHaveBeenCalledWith(USER, edit)
    await all.post.DELETE!(request(`posts/${POST_ID}`, 'DELETE'), params(POST_ID))
    expect(mocks.remove).toHaveBeenCalledWith(USER, POST_ID)
    await all.restore.POST!(request(`posts/${POST_ID}/restore`, 'POST'), params(POST_ID))
    expect(mocks.restore).toHaveBeenCalledWith(USER, POST_ID)
    for (const [name, fn] of [['save', mocks.save], ['hide', mocks.hide], ['mute', mocks.mute]] as const) {
      const req = request(`posts/${POST_ID}/${name}`, 'POST')
      await all[name].POST!(req, params(POST_ID))
      expect(fn).toHaveBeenCalledWith(USER, POST_ID, req)
    }
    await all.saved.GET!(request('posts/saved'), undefined)
    expect(mocks.saved).toHaveBeenCalledWith(USER)
    // GET /posts/:id is unchanged.
    await all.post.GET!(request(`posts/${POST_ID}`), params(POST_ID))
    expect(mocks.post).toHaveBeenCalledWith(USER, POST_ID)
  })
})
