import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  candidates: vi.fn(async () => Response.json({ candidates: [] })),
  remove: vi.fn(async () => Response.json({ removed: true })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-photo-tags', () => ({ mobilePhotoTags: { candidates: mocks.candidates, remove: mocks.remove } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, context: unknown) => Promise<Response>
const methods = (route: Record<string, unknown>) => Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))
const signedOut = { user: null, sessionRevoked: false, tokenPresent: false }
const signedIn = { user: USER, sessionRevoked: false, tokenPresent: true }

describe('mobile photo tag routes (batch 6)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('GET /posts/photo-tag-candidates: only GET, only for a signed-in member', async () => {
    const route = await import('./route') as unknown as Record<string, Route | undefined>
    expect(methods(route)).toEqual(['GET'])
    const request = () => new Request('https://seanshore.example/api/mobile/v1/posts/photo-tag-candidates?q=a')
    mocks.verifyMobileRequest.mockResolvedValue(signedOut)
    expect((await route.GET!(request(), undefined)).status).toBe(401)
    expect(mocks.candidates).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValue(signedIn)
    expect((await route.GET!(request(), undefined)).status).toBe(200)
    expect(mocks.candidates).toHaveBeenCalledWith(USER, expect.any(Request))
  })

  it('DELETE /posts/:id/photo-tags/:mediaId: only DELETE, only for a signed-in member, with both ids', async () => {
    const route = await import('../[id]/photo-tags/[mediaId]/route') as unknown as Record<string, Route | undefined>
    expect(methods(route)).toEqual(['DELETE'])
    const request = () => new Request('https://seanshore.example/api/mobile/v1/posts/p/photo-tags/m', { method: 'DELETE' })
    const context = { params: Promise.resolve({ id: 'p', mediaId: 'm' }) }
    mocks.verifyMobileRequest.mockResolvedValue(signedOut)
    expect((await route.DELETE!(request(), context)).status).toBe(401)
    expect(mocks.remove).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValue(signedIn)
    expect((await route.DELETE!(request(), { params: Promise.resolve({ id: 'p', mediaId: 'm' }) })).status).toBe(200)
    expect(mocks.remove).toHaveBeenCalledWith(USER, 'p', 'm', expect.any(Request))
  })
})
