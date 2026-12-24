import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  list: vi.fn(async () => Response.json({ blocked: [], muted: [] })),
  unmute: vi.fn(async () => Response.json({ muteId: 'm', unmuted: true })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-blocked', () => ({ mobileBlocked: { list: mocks.list, unmute: mocks.unmute } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const MUTE_ID = '00000000-0000-4000-8000-0000000000e1'
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>
const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const params = { params: Promise.resolve({ muteId: MUTE_ID }) }

async function routes() {
  return {
    blocked: await import('./route') as unknown as Module,
    muted: await import('../muted/[muteId]/route') as unknown as Module,
  }
}
const methods = (route: Module) => Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile Blocked & muted routes (batch 3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('offer only their methods', async () => {
    const all = await routes()
    expect(methods(all.blocked)).toEqual(['GET'])
    expect(methods(all.muted)).toEqual(['DELETE'])
  })

  it('pass the member (and the entry id) through', async () => {
    const all = await routes()
    await all.blocked.GET!(request('network/blocked'), undefined)
    expect(mocks.list).toHaveBeenCalledWith(USER)
    await all.muted.DELETE!(request(`network/muted/${MUTE_ID}`, 'DELETE'), params)
    expect(mocks.unmute).toHaveBeenCalledWith(USER, MUTE_ID)
  })

  it('refuse a request without a signed-in member (401) before reading or changing anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const all = await routes()
    expect((await all.blocked.GET!(request('network/blocked'), undefined)).status).toBe(401)
    expect((await all.muted.DELETE!(request(`network/muted/${MUTE_ID}`, 'DELETE'), params)).status).toBe(401)
    expect(mocks.list).not.toHaveBeenCalled()
    expect(mocks.unmute).not.toHaveBeenCalled()
  })
})
