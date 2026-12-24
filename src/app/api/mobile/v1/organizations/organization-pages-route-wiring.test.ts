import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  pages: {
    hub: vi.fn(async () => Response.json({ pages: [] })),
    requestAccess: vi.fn(async () => Response.json({ request: {} }, { status: 201 })),
    withdrawRequest: vi.fn(async () => Response.json({ request: {} })),
    events: vi.fn(async () => Response.json({ events: [] })),
    courses: vi.fn(async () => Response.json({ courses: [], hiddenPaidCourses: false })),
    people: vi.fn(async () => Response.json({ total: 0, people: [] })),
  },
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-organization-pages', () => ({ mobileOrganizationPages: mocks.pages }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ID = '00000000-0000-4000-8000-0000000000a1'
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>
const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const slug = () => ({ params: Promise.resolve({ slug: 'placeholder-shipping' }) })
const methods = (module: Module) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key)).sort()

async function routes() {
  const paths = {
    hub: './route',
    request: './[slug]/access-request/route',
    withdraw: './[slug]/access-requests/[requestId]/route',
    events: './[slug]/events/route',
    courses: './[slug]/courses/route',
    people: './[slug]/people/route',
  }
  return {
    hub: await import(paths.hub) as Module,
    request: await import(paths.request) as Module,
    withdraw: await import(paths.withdraw) as Module,
    events: await import(paths.events) as Module,
    courses: await import(paths.courses) as Module,
    people: await import(paths.people) as Module,
  }
}

describe('mobile organisation page routes (Part E)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const all = await routes()
    expect(methods(all.hub)).toEqual(['GET'])
    expect(methods(all.request)).toEqual(['POST'])
    expect(methods(all.withdraw)).toEqual(['DELETE'])
    expect(methods(all.events)).toEqual(['GET'])
    expect(methods(all.courses)).toEqual(['GET'])
    expect(methods(all.people)).toEqual(['GET'])
  })

  it('refuse a request without a signed-in member (401) before doing anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const all = await routes()
    expect((await all.hub.GET!(request('organizations'), undefined)).status).toBe(401)
    expect((await all.request.POST!(request('organizations/x/access-request', 'POST'), slug())).status).toBe(401)
    expect((await all.withdraw.DELETE!(request(`organizations/x/access-requests/${ID}`, 'DELETE'), { params: Promise.resolve({ slug: 'x', requestId: ID }) })).status).toBe(401)
    expect((await all.events.GET!(request('organizations/x/events'), slug())).status).toBe(401)
    expect((await all.courses.GET!(request('organizations/x/courses'), slug())).status).toBe(401)
    expect((await all.people.GET!(request('organizations/x/people'), slug())).status).toBe(401)
    for (const handler of Object.values(mocks.pages)) expect(handler).not.toHaveBeenCalled()
  })

  it('pass the bearer member, the path and the request on to the factory', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    const hub = request('organizations?q=ship')
    await all.hub.GET!(hub, undefined)
    expect(mocks.pages.hub).toHaveBeenCalledWith(USER, hub)
    const post = request('organizations/placeholder-shipping/access-request', 'POST')
    expect((await all.request.POST!(post, slug())).status).toBe(201)
    expect(mocks.pages.requestAccess).toHaveBeenCalledWith(USER, 'placeholder-shipping', post)
    await all.withdraw.DELETE!(request(`organizations/placeholder-shipping/access-requests/${ID}`, 'DELETE'), { params: Promise.resolve({ slug: 'placeholder-shipping', requestId: ID }) })
    expect(mocks.pages.withdrawRequest).toHaveBeenCalledWith(USER, 'placeholder-shipping', ID)
    await all.events.GET!(request('organizations/placeholder-shipping/events'), slug())
    expect(mocks.pages.events).toHaveBeenCalledWith(USER, 'placeholder-shipping')
    await all.courses.GET!(request('organizations/placeholder-shipping/courses'), slug())
    expect(mocks.pages.courses).toHaveBeenCalledWith(USER, 'placeholder-shipping')
    await all.people.GET!(request('organizations/placeholder-shipping/people'), slug())
    expect(mocks.pages.people).toHaveBeenCalledWith(USER, 'placeholder-shipping')
  })
})
