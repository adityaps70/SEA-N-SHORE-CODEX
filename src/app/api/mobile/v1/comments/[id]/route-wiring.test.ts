import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  reactToComment: vi.fn(async () => Response.json({ reaction: 'like', reactions: 1 })),
  deleteComment: vi.fn(async () => Response.json({ commentId: 'c', comment: null, comments: 0 })),
  comment: vi.fn(async () => Response.json({ comment: {} })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-post-interactions', () => ({
  mobilePostInteractions: { reactToComment: mocks.reactToComment, deleteComment: mocks.deleteComment, comment: mocks.comment },
}))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const COMMENT_ID = '00000000-0000-4000-8000-0000000000c1'
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (path: string, method: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const params = <T extends object>(value: T) => ({ params: Promise.resolve(value) })

describe('app comment routes (batch 1) are bearer routes wired to the shared handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('POST /comments/:id/reaction', async () => {
    const route = await import('./reaction/route') as unknown as Record<string, Route | undefined>
    expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['POST'])
    const req = request(`comments/${COMMENT_ID}/reaction`, 'POST')
    expect((await route.POST!(req, params({ id: COMMENT_ID }))).status).toBe(200)
    expect(mocks.reactToComment).toHaveBeenCalledWith(USER, COMMENT_ID, req)
  })

  it('DELETE /comments/:id', async () => {
    const route = await import('./route') as unknown as Record<string, Route | undefined>
    expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['DELETE'])
    expect((await route.DELETE!(request(`comments/${COMMENT_ID}`, 'DELETE'), params({ id: COMMENT_ID }))).status).toBe(200)
    expect(mocks.deleteComment).toHaveBeenCalledWith(USER, COMMENT_ID)
  })

  it('answers 401 without a valid bearer token, before any handler runs', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const route = await import('./route') as unknown as Record<string, Route | undefined>
    expect((await route.DELETE!(request(`comments/${COMMENT_ID}`, 'DELETE'), params({ id: COMMENT_ID }))).status).toBe(401)
    expect(mocks.deleteComment).not.toHaveBeenCalled()
  })
})
