import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  get: vi.fn(async () => Response.json({ profile: {} })),
  change: vi.fn(async () => Response.json({ profile: {} })),
  photoUpload: vi.fn(async () => Response.json({ upload: {} })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-profile-edit', () => ({ mobileProfileEdit: { get: mocks.get, change: mocks.change, photoUpload: mocks.photoUpload } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (path: string, method: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const methods = (route: Record<string, unknown>) => Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile edit profile routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods, and only to a signed-in member, who is passed through', async () => {
    const profile = await import('./route') as unknown as Record<string, Route | undefined>
    const upload = await import('./photo-upload/route') as unknown as Record<string, Route | undefined>
    expect(methods(profile)).toEqual(['GET', 'POST'])
    expect(methods(upload)).toEqual(['POST'])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await profile.GET!(request('profile', 'GET'), undefined)).status).toBe(401)
    expect((await profile.POST!(request('profile', 'POST'), undefined)).status).toBe(401)
    expect((await upload.POST!(request('profile/photo-upload', 'POST'), undefined)).status).toBe(401)
    expect(mocks.get).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    await profile.GET!(request('profile', 'GET'), undefined)
    expect(mocks.get).toHaveBeenCalledWith(USER)
    await profile.POST!(request('profile', 'POST'), undefined)
    expect(mocks.change).toHaveBeenCalledWith(USER, expect.any(Request))
    await upload.POST!(request('profile/photo-upload', 'POST'), undefined)
    expect(mocks.photoUpload).toHaveBeenCalledWith(USER, expect.any(Request))
  })
})
