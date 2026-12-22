import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  searchJobs: vi.fn(),
  getPublishedJob: vi.fn(),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/jobs/repository', () => ({ jobsRepository: { searchJobs: mocks.searchJobs, getPublishedJob: mocks.getPublishedJob } }))
vi.mock('@/lib/site-url', () => ({ siteOrigin: () => 'https://seanshore.example' }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const JOB_ID = '00000000-0000-4000-8000-000000000001'

type Route = (request: Request, params: unknown) => Promise<Response>

async function routes() {
  const listPath = './route'
  const detailPath = './[id]/route'
  const list = await import(listPath) as Record<string, Route | undefined>
  const detail = await import(detailPath) as Record<string, Route | undefined>
  return { list, detail }
}

const request = (path: string, authorization?: string) =>
  new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: authorization ? { authorization } : undefined })

describe('mobile jobs routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('are read-only: GET and nothing else', async () => {
    const { list, detail } = await routes()
    for (const routeModule of [list, detail]) {
      expect(typeof routeModule.GET).toBe('function')
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(routeModule[method], method).toBeUndefined()
    }
  })

  it('refuse a request without a bearer token (401 auth_required), before reading any job', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const { list, detail } = await routes()
    const responses = [
      await list.GET!(request('jobs'), undefined),
      await detail.GET!(request(`jobs/${JOB_ID}`), { params: Promise.resolve({ id: JOB_ID }) }),
    ]
    for (const response of responses) {
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({ error: { code: 'auth_required', message: 'Sign in to continue.' } })
    }
    expect(mocks.searchJobs).not.toHaveBeenCalled()
    expect(mocks.getPublishedJob).not.toHaveBeenCalled()
  })

  it('refuse a device that was signed out (401 session_revoked)', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: true, tokenPresent: true })
    const { list } = await routes()
    const response = await list.GET!(request('jobs', 'Bearer a.b.c'), undefined)
    expect(response.status).toBe(401)
    expect((await response.json()).error.code).toBe('session_revoked')
  })

  it('serve a signed-in member: the list and a 404 for a job that is not open', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.searchJobs.mockResolvedValue([])
    mocks.getPublishedJob.mockResolvedValue(null)
    const { list, detail } = await routes()
    const listed = await list.GET!(request('jobs?q=master', 'Bearer a.b.c'), undefined)
    expect(listed.status).toBe(200)
    expect(await listed.json()).toEqual({ jobs: [], nextCursor: null })
    const missing = await detail.GET!(request(`jobs/${JOB_ID}`, 'Bearer a.b.c'), { params: Promise.resolve({ id: JOB_ID }) })
    expect(missing.status).toBe(404)
    expect(mocks.getPublishedJob).toHaveBeenCalledWith(JOB_ID)
  })
})
