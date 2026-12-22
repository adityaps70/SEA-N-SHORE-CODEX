import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  vote: vi.fn(async () => Response.json({ poll: null })),
  newCount: vi.fn(async () => Response.json({ count: 0 })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-poll-new-posts', () => ({ mobilePollNewPosts: { vote: mocks.vote, newCount: mocks.newCount } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const POST_ID = '00000000-0000-4000-8000-0000000000a1'
type Route = (request: Request, params: unknown) => Promise<Response>

async function routes() {
  const paths = { vote: './route', count: '../../../feed/new-count/route' }
  return {
    vote: await import(paths.vote) as Record<string, Route | undefined>,
    count: await import(paths.count) as Record<string, Route | undefined>,
  }
}

const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const params = { params: Promise.resolve({ id: POST_ID }) }
const methods = (module: Record<string, unknown>) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile poll vote and new posts count routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const { vote, count } = await routes()
    expect(methods(vote)).toEqual(['POST'])
    expect(methods(count)).toEqual(['GET'])
  })

  it('refuse a request without a signed-in member (401) before voting or counting', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const { vote, count } = await routes()
    expect((await vote.POST!(request(`posts/${POST_ID}/vote`, 'POST'), params)).status).toBe(401)
    expect((await count.GET!(request('feed/new-count?since=2026-12-22T08:00:00Z'), undefined)).status).toBe(401)
    expect(mocks.vote).not.toHaveBeenCalled()
    expect(mocks.newCount).not.toHaveBeenCalled()
  })

  it('pass the member, the path id and the request on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const { vote, count } = await routes()
    const voteRequest = request(`posts/${POST_ID}/vote`, 'POST')
    expect((await vote.POST!(voteRequest, params)).status).toBe(200)
    expect(mocks.vote).toHaveBeenCalledWith(USER, POST_ID, voteRequest)
    const countRequest = request('feed/new-count?since=2026-12-22T08:00:00Z')
    expect((await count.GET!(countRequest, undefined)).status).toBe(200)
    expect(mocks.newCount).toHaveBeenCalledWith(USER, countRequest)
  })
})
