import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  myJobs: {
    saved: vi.fn(async () => Response.json({ jobs: [] })),
    saveState: vi.fn(async () => Response.json({ saved: false })),
    save: vi.fn(async () => Response.json({ saved: true })),
    applications: vi.fn(async () => Response.json({ applications: [] })),
    withdraw: vi.fn(async () => Response.json({ withdrawn: true })),
    alerts: vi.fn(async () => Response.json({ alerts: [] })),
    changeAlert: vi.fn(async () => Response.json({ alerts: [] })),
  },
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-my-jobs', () => ({ mobileMyJobs: mocks.myJobs }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ID = '00000000-0000-4000-8000-000000000001'
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>

async function routes() {
  const paths = {
    saved: './saved/route',
    save: './[id]/save/route',
    applications: './applications/route',
    withdraw: './applications/[id]/withdraw/route',
    alerts: './alerts/route',
  }
  return {
    saved: await import(paths.saved) as Module,
    save: await import(paths.save) as Module,
    applications: await import(paths.applications) as Module,
    withdraw: await import(paths.withdraw) as Module,
    alerts: await import(paths.alerts) as Module,
  }
}

const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const params = { params: Promise.resolve({ id: ID }) }
const methods = (module: Record<string, unknown>) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key)).sort()

describe('mobile My jobs routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const r = await routes()
    expect(methods(r.saved)).toEqual(['GET'])
    expect(methods(r.save)).toEqual(['GET', 'POST'])
    expect(methods(r.applications)).toEqual(['GET'])
    expect(methods(r.withdraw)).toEqual(['POST'])
    expect(methods(r.alerts)).toEqual(['GET', 'POST'])
  })

  it('refuse a request without a signed-in member (401) before doing anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const r = await routes()
    expect((await r.saved.GET!(request('jobs/saved'), undefined)).status).toBe(401)
    expect((await r.save.POST!(request(`jobs/${ID}/save`, 'POST'), params)).status).toBe(401)
    expect((await r.applications.GET!(request('jobs/applications'), undefined)).status).toBe(401)
    expect((await r.withdraw.POST!(request(`jobs/applications/${ID}/withdraw`, 'POST'), params)).status).toBe(401)
    expect((await r.alerts.POST!(request('jobs/alerts', 'POST'), undefined)).status).toBe(401)
    for (const handler of Object.values(mocks.myJobs)) expect(handler).not.toHaveBeenCalled()
  })

  it('pass the member, the path id and the request on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const r = await routes()
    await r.saved.GET!(request('jobs/saved'), undefined)
    expect(mocks.myJobs.saved).toHaveBeenCalledWith(USER)
    await r.save.GET!(request(`jobs/${ID}/save`), params)
    expect(mocks.myJobs.saveState).toHaveBeenCalledWith(USER, ID)
    const saveRequest = request(`jobs/${ID}/save`, 'POST')
    await r.save.POST!(saveRequest, params)
    expect(mocks.myJobs.save).toHaveBeenCalledWith(USER, ID, saveRequest)
    await r.applications.GET!(request('jobs/applications'), undefined)
    expect(mocks.myJobs.applications).toHaveBeenCalledWith(USER)
    await r.withdraw.POST!(request(`jobs/applications/${ID}/withdraw`, 'POST'), params)
    expect(mocks.myJobs.withdraw).toHaveBeenCalledWith(USER, ID)
    await r.alerts.GET!(request('jobs/alerts'), undefined)
    expect(mocks.myJobs.alerts).toHaveBeenCalledWith(USER)
    const alertRequest = request('jobs/alerts', 'POST')
    await r.alerts.POST!(alertRequest, undefined)
    expect(mocks.myJobs.changeAlert).toHaveBeenCalledWith(USER, alertRequest)
  })
})
