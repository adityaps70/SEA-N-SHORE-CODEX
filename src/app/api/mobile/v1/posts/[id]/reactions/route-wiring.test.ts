import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  post: vi.fn(async () => Response.json({ reactors: [], nextCursor: null })),
  comment: vi.fn(async () => Response.json({ reactors: [], nextCursor: null })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-reactions', () => ({ mobileReactions: { post: mocks.post, comment: mocks.comment } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ID = '00000000-0000-4000-8000-0000000000a1'
type Route = (request: Request, params: unknown) => Promise<Response>

async function routes() {
  const paths = { post: './route', comment: '../../../comments/[id]/reactions/route' }
  return {
    post: await import(paths.post) as Record<string, Route | undefined>,
    comment: await import(paths.comment) as Record<string, Route | undefined>,
  }
}

const request = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const methods = (route: Record<string, unknown>) => Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))

describe('who-reacted routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only GET', async () => {
    const { post, comment } = await routes()
    expect(methods(post)).toEqual(['GET'])
    expect(methods(comment)).toEqual(['GET'])
  })

  it('pass the bearer member, the id from the path and the request to the reaction list', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const { post, comment } = await routes()
    expect((await post.GET!(request(`posts/${ID}/reactions?reaction=like`), params(ID))).status).toBe(200)
    expect(mocks.post).toHaveBeenCalledWith(USER, ID, expect.any(Request))
    expect((await comment.GET!(request(`comments/${ID}/reactions`), params(ID))).status).toBe(200)
    expect(mocks.comment).toHaveBeenCalledWith(USER, ID, expect.any(Request))
  })

  it('refuse a request without a signed-in member (401) before reading anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const { post, comment } = await routes()
    expect((await post.GET!(request(`posts/${ID}/reactions`), params(ID))).status).toBe(401)
    expect((await comment.GET!(request(`comments/${ID}/reactions`), params(ID))).status).toBe(401)
    expect(mocks.post).not.toHaveBeenCalled()
    expect(mocks.comment).not.toHaveBeenCalled()
  })
})
