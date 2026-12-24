import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  list: vi.fn(async () => Response.json({ view: 'upcoming', events: [] })),
  mine: vi.fn(async () => Response.json({ upcoming: [], past: [] })),
  detail: vi.fn(async () => Response.json({ event: null })),
  attend: vi.fn(async () => Response.json({ event: null })),
  withdraw: vi.fn(async () => Response.json({ event: null })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-events', () => ({
  mobileEvents: { list: mocks.list, mine: mocks.mine, detail: mocks.detail, attend: mocks.attend, withdraw: mocks.withdraw },
}))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const EVENT_ID = '00000000-0000-4000-8000-0000000000e1'
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>

async function routes() {
  const paths = { list: './route', mine: './my/route', detail: './[id]/route', attend: './[id]/attend/route', withdraw: './[id]/withdraw/route' }
  return {
    list: await import(paths.list) as Module,
    mine: await import(paths.mine) as Module,
    detail: await import(paths.detail) as Module,
    attend: await import(paths.attend) as Module,
    withdraw: await import(paths.withdraw) as Module,
  }
}

const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const params = { params: Promise.resolve({ id: EVENT_ID }) }
const methods = (module: Record<string, unknown>) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile event routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const all = await routes()
    expect(methods(all.list)).toEqual(['GET'])
    expect(methods(all.mine)).toEqual(['GET'])
    expect(methods(all.detail)).toEqual(['GET'])
    expect(methods(all.attend)).toEqual(['POST'])
    expect(methods(all.withdraw)).toEqual(['POST'])
  })

  it('refuse a request without a signed-in member (401) before reading or changing anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const all = await routes()
    expect((await all.list.GET!(request('events'), undefined)).status).toBe(401)
    expect((await all.mine.GET!(request('events/my'), undefined)).status).toBe(401)
    expect((await all.detail.GET!(request(`events/${EVENT_ID}`), params)).status).toBe(401)
    expect((await all.attend.POST!(request(`events/${EVENT_ID}/attend`, 'POST'), params)).status).toBe(401)
    expect((await all.withdraw.POST!(request(`events/${EVENT_ID}/withdraw`, 'POST'), params)).status).toBe(401)
    for (const handler of [mocks.list, mocks.mine, mocks.detail, mocks.attend, mocks.withdraw]) expect(handler).not.toHaveBeenCalled()
  })

  it('pass the member, the event id and the request on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    const listRequest = request('events?view=past')
    expect((await all.list.GET!(listRequest, undefined)).status).toBe(200)
    expect(mocks.list).toHaveBeenCalledWith(USER, listRequest)
    expect((await all.mine.GET!(request('events/my'), undefined)).status).toBe(200)
    expect(mocks.mine).toHaveBeenCalledWith(USER)
    expect((await all.detail.GET!(request(`events/${EVENT_ID}`), params)).status).toBe(200)
    expect(mocks.detail).toHaveBeenCalledWith(USER, EVENT_ID)
    expect((await all.attend.POST!(request(`events/${EVENT_ID}/attend`, 'POST'), params)).status).toBe(200)
    expect(mocks.attend).toHaveBeenCalledWith(USER, EVENT_ID)
    expect((await all.withdraw.POST!(request(`events/${EVENT_ID}/withdraw`, 'POST'), params)).status).toBe(200)
    expect(mocks.withdraw).toHaveBeenCalledWith(USER, EVENT_ID)
  })
})
