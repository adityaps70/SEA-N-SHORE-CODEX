import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  search: vi.fn(async () => Response.json({ people: [], jobs: [], orgs: [] })),
  organization: vi.fn(async () => Response.json({ organization: {}, jobs: [] })),
  organizationPosts: vi.fn(async () => Response.json({ posts: [], next: null, caughtUp: true })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-search', () => ({ mobileSearch: { search: mocks.search }, mobileOrganizations: { organization: mocks.organization } }))
vi.mock('@/features/mobile-api/production-feed', () => ({ mobileFeed: { organizationPosts: mocks.organizationPosts } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })
const params = <T extends object>(value: T) => ({ params: Promise.resolve(value) })

async function routes() {
  const paths = { search: './route', organization: '../organizations/[slug]/route', posts: '../organizations/[slug]/posts/route' }
  return {
    search: await import(paths.search) as Record<string, Route | undefined>,
    organization: await import(paths.organization) as Record<string, Route | undefined>,
    posts: await import(paths.posts) as Record<string, Route | undefined>,
  }
}

describe('mobile search and organisation routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only GET, and only to a signed-in member', async () => {
    const all = await routes()
    for (const route of Object.values(all)) expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['GET'])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await all.search.GET!(request('search?q=a'), undefined)).status).toBe(401)
    expect((await all.organization.GET!(request('organizations/x'), params({ slug: 'x' }))).status).toBe(401)
    expect((await all.posts.GET!(request('organizations/x/posts'), params({ slug: 'x' }))).status).toBe(401)
    for (const fn of [mocks.search, mocks.organization, mocks.organizationPosts]) expect(fn).not.toHaveBeenCalled()
  })

  it('pass the member and the slug through', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    await all.search.GET!(request('search?q=a'), undefined)
    expect(mocks.search).toHaveBeenCalledWith(USER, expect.any(Request))
    await all.organization.GET!(request('organizations/placeholder-shipping'), params({ slug: 'placeholder-shipping' }))
    expect(mocks.organization).toHaveBeenCalledWith(USER, 'placeholder-shipping')
    await all.posts.GET!(request('organizations/placeholder-shipping/posts'), params({ slug: 'placeholder-shipping' }))
    expect(mocks.organizationPosts).toHaveBeenCalledWith(USER, 'placeholder-shipping', expect.any(Request))
  })
})
