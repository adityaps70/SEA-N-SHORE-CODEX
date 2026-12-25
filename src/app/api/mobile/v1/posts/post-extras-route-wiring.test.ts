import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  publishers: vi.fn(async () => Response.json({ organizations: [] })),
  feedback: vi.fn(async () => Response.json({ recorded: true })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-post-extras', () => ({ mobilePostExtras: { publishers: mocks.publishers, feedback: mocks.feedback } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const POST_ID = '00000000-0000-4000-8000-0000000000a1'
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>

async function routes() {
  const paths = { publishers: './publishers/route', feedback: './[id]/feedback/route' }
  return { publishers: await import(paths.publishers) as Module, feedback: await import(paths.feedback) as Module }
}

const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const methods = (module: Module) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key)).sort()

describe('mobile post extras routes (C1 publishers, C3 feedback)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const all = await routes()
    expect(methods(all.publishers)).toEqual(['GET'])
    expect(methods(all.feedback)).toEqual(['POST'])
  })

  it('refuse a request without a signed-in member (401) before doing anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const all = await routes()
    expect((await all.publishers.GET!(request('posts/publishers'), undefined)).status).toBe(401)
    expect((await all.feedback.POST!(request(`posts/${POST_ID}/feedback`, 'POST'), params(POST_ID))).status).toBe(401)
    expect(mocks.publishers).not.toHaveBeenCalled()
    expect(mocks.feedback).not.toHaveBeenCalled()
  })

  it('pass the bearer member, the path id and the request on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    expect((await all.publishers.GET!(request('posts/publishers'), undefined)).status).toBe(200)
    expect(mocks.publishers).toHaveBeenCalledWith(USER)
    const req = request(`posts/${POST_ID}/feedback`, 'POST')
    expect((await all.feedback.POST!(req, params(POST_ID))).status).toBe(200)
    expect(mocks.feedback).toHaveBeenCalledWith(USER, POST_ID, req)
  })
})
