import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  list: vi.fn(async () => Response.json({ incidents: [] })),
  incident: vi.fn(async () => Response.json({ incident: {} })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-incidents', () => ({ mobileIncidents: { list: mocks.list, incident: mocks.incident } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/learn/${path}`, { headers: { authorization: 'Bearer t' } })
const methods = (route: Record<string, unknown>) => Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile incident routes (26 Dec)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only GET, only to a signed-in member, with the slug from the path', async () => {
    const list = await import('./route') as unknown as Record<string, Route | undefined>
    const one = await import('./[slug]/route') as unknown as Record<string, Route | undefined>
    expect([methods(list), methods(one)]).toEqual([['GET'], ['GET']])

    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await list.GET!(request('incidents'), undefined)).status).toBe(401)
    expect((await one.GET!(request('incidents/lem-verbena-engine-room-fire'), { params: Promise.resolve({ slug: 'lem-verbena-engine-room-fire' }) })).status).toBe(401)
    expect(mocks.list).not.toHaveBeenCalled()
    expect(mocks.incident).not.toHaveBeenCalled()

    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    await list.GET!(request('incidents'), undefined)
    expect(mocks.list).toHaveBeenCalledTimes(1)
    await one.GET!(request('incidents/lem-verbena-engine-room-fire'), { params: Promise.resolve({ slug: 'lem-verbena-engine-room-fire' }) })
    expect(mocks.incident).toHaveBeenCalledWith(USER, 'lem-verbena-engine-room-fire')
  })
})
