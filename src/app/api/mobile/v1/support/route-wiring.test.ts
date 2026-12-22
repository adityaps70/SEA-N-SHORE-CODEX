import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  form: vi.fn(async () => Response.json({})),
  action: vi.fn(async () => Response.json({})),
  list: vi.fn(async () => Response.json({})),
  request: vi.fn(async () => Response.json({})),
  guides: vi.fn(async () => Response.json({})),
  guide: vi.fn(async () => Response.json({})),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-support', () => ({
  mobileSupport: { form: mocks.form, action: mocks.action, list: mocks.list, request: mocks.request },
  mobileGuides: { list: mocks.guides, guide: mocks.guide },
}))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ID = '00000000-0000-4000-8000-0000000000a1'
type Module = Record<string, ((request: Request, params: unknown) => Promise<Response>) | undefined>

async function routes() {
  const paths = { support: './route', list: './requests/route', one: './requests/[id]/route', guides: '../guides/route', guide: '../guides/[slug]/route' }
  return {
    support: await import(paths.support) as Module,
    list: await import(paths.list) as Module,
    one: await import(paths.one) as Module,
    guides: await import(paths.guides) as Module,
    guide: await import(paths.guide) as Module,
  }
}
const request = (method = 'GET') => new Request('https://seanshore.example/api/mobile/v1/support', { method, headers: { authorization: 'Bearer t' } })
const methods = (module: Module) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key)).sort()
const byId = { params: Promise.resolve({ id: ID }) }
const bySlug = { params: Promise.resolve({ slug: 'ballast' }) }

describe('mobile support and guide routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const all = await routes()
    expect([all.support, all.list, all.one, all.guides, all.guide].map(methods)).toEqual([['GET', 'POST'], ['GET'], ['GET'], ['GET'], ['GET']])
  })

  it('refuse a request without a signed-in member (401) before anything runs', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const all = await routes()
    expect((await all.support.GET!(request(), undefined)).status).toBe(401)
    expect((await all.support.POST!(request('POST'), undefined)).status).toBe(401)
    expect((await all.list.GET!(request(), undefined)).status).toBe(401)
    expect((await all.one.GET!(request(), byId)).status).toBe(401)
    expect((await all.guides.GET!(request(), undefined)).status).toBe(401)
    expect((await all.guide.GET!(request(), bySlug)).status).toBe(401)
    for (const fn of [mocks.form, mocks.action, mocks.list, mocks.request, mocks.guides, mocks.guide]) expect(fn).not.toHaveBeenCalled()
  })

  it('pass the member, the path ids and the request on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    await all.support.GET!(request(), undefined)
    expect(mocks.form).toHaveBeenCalledWith(USER)
    const send = request('POST')
    await all.support.POST!(send, undefined)
    expect(mocks.action).toHaveBeenCalledWith(USER, send)
    await all.list.GET!(request(), undefined)
    expect(mocks.list).toHaveBeenCalledWith(USER)
    await all.one.GET!(request(), byId)
    expect(mocks.request).toHaveBeenCalledWith(USER, ID)
    await all.guides.GET!(request(), undefined)
    expect(mocks.guides).toHaveBeenCalledTimes(1)
    await all.guide.GET!(request(), bySlug)
    expect(mocks.guide).toHaveBeenCalledWith(USER, 'ballast')
  })
})
