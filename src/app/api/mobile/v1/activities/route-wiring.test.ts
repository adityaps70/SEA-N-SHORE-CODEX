import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  list: vi.fn(async () => Response.json({ tab: 'posts', posts: [], next: null })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-activities', () => ({ mobileActivities: { list: mocks.list } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>

const ROUTE_PATH = './route'
const route = async () => await import(ROUTE_PATH) as Module
const request = (query = '') => new Request(`https://seanshore.example/api/mobile/v1/activities${query}`, { headers: { authorization: 'Bearer t' } })

describe('mobile activities route (D1)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offers only GET', async () => {
    expect(Object.keys(await route()).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['GET'])
  })

  it('refuses a request without a signed-in member (401) before reading anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await (await route()).GET!(request('?tab=posts'), undefined)).status).toBe(401)
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('passes the bearer member and the request to the activities factory', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const req = request('?tab=hidden')
    expect((await (await route()).GET!(req, undefined)).status).toBe(200)
    expect(mocks.list).toHaveBeenCalledWith(USER, req)
  })
})
