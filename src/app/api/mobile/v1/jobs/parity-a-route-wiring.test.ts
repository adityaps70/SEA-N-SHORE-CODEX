import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Parity part A: each jobs route calls its factory method with the bearer member, the path id and the request. */
const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  jobs: {
    list: vi.fn(async () => Response.json({ jobs: [] })),
    byId: vi.fn(async () => Response.json({ job: {} })),
    filters: vi.fn(async () => Response.json({ ranks: [] })),
    notInterested: vi.fn(async () => Response.json({ dismissed: true })),
  },
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-jobs', () => ({ mobileJobs: mocks.jobs }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ID = '00000000-0000-4000-8000-000000000001'
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>

async function routes() {
  const paths = { list: './route', detail: './[id]/route', filters: './filters/route', notInterested: './[id]/not-interested/route' }
  return {
    list: await import(paths.list) as Module,
    detail: await import(paths.detail) as Module,
    filters: await import(paths.filters) as Module,
    notInterested: await import(paths.notInterested) as Module,
  }
}

const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const params = { params: Promise.resolve({ id: ID }) }
const methods = (module: Module) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key)).sort()

describe('mobile jobs routes (parity part A wiring)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const r = await routes()
    expect(methods(r.list)).toEqual(['GET'])
    expect(methods(r.detail)).toEqual(['GET'])
    expect(methods(r.filters)).toEqual(['GET'])
    expect(methods(r.notInterested)).toEqual(['POST'])
  })

  it('refuse a request without a signed-in member (401) before doing anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const r = await routes()
    expect((await r.notInterested.POST!(request(`jobs/${ID}/not-interested`, 'POST'), params)).status).toBe(401)
    expect((await r.detail.GET!(request(`jobs/${ID}?includeClosed=1`), params)).status).toBe(401)
    for (const handler of Object.values(mocks.jobs)) expect(handler).not.toHaveBeenCalled()
  })

  it('pass the member, the path id and the request on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const r = await routes()
    const listRequest = request('jobs?mode=sea')
    await r.list.GET!(listRequest, undefined)
    expect(mocks.jobs.list).toHaveBeenCalledWith(USER, listRequest)
    const detailRequest = request(`jobs/${ID}?includeClosed=1`)
    await r.detail.GET!(detailRequest, params)
    expect(mocks.jobs.byId).toHaveBeenCalledWith(USER, ID, detailRequest)
    const dismissRequest = request(`jobs/${ID}/not-interested`, 'POST')
    await r.notInterested.POST!(dismissRequest, params)
    expect(mocks.jobs.notInterested).toHaveBeenCalledWith(USER, ID, dismissRequest)
  })
})
