import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  register: vi.fn(async () => Response.json({ registered: true })),
  remove: vi.fn(async () => Response.json({ removed: true })),
  preferences: vi.fn(async () => Response.json({ preferences: [] })),
  setPreference: vi.fn(async () => Response.json({ preferences: [] })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-push', () => ({
  mobilePush: { register: mocks.register, remove: mocks.remove, preferences: mocks.preferences, setPreference: mocks.setPreference },
}))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (path: string, method = 'POST') => new Request(`https://seanshore.example/api/mobile/v1/push/${path}`, { method, headers: { authorization: 'Bearer t' } })
const methods = (route: Record<string, unknown>) => Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile push routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods, and only to a signed-in member', async () => {
    const paths = ['./devices/route', './devices/remove/route', './preferences/route']
    const [devices, remove, preferences] = await Promise.all(paths.map(async (path) => await import(path) as unknown as Record<string, Route | undefined>))
    expect([devices, remove, preferences].map((route) => methods(route!))).toEqual([['POST'], ['POST'], ['GET', 'POST']])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await devices!.POST!(request('devices'), undefined)).status).toBe(401)
    expect(mocks.register).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    await devices!.POST!(request('devices'), undefined)
    expect(mocks.register).toHaveBeenCalledWith(USER, expect.any(Request))
    await remove!.POST!(request('devices/remove'), undefined)
    expect(mocks.remove).toHaveBeenCalledWith(USER, expect.any(Request))
    await preferences!.GET!(request('preferences', 'GET'), undefined)
    expect(mocks.preferences).toHaveBeenCalledWith(USER)
    await preferences!.POST!(request('preferences'), undefined)
    expect(mocks.setPreference).toHaveBeenCalledWith(USER, expect.any(Request))
  })
})
