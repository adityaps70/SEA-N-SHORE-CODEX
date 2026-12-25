import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 5 (My jobs): the production wiring, through the real routes, for a member signed in with a bearer token and no
 * website cookie session. The cookie-bound reads the website's own actions use (features/jobs/actions.ts) throw here,
 * as they would for an app request, so a route that touched one would fail.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => { throw new AwsAuthenticationRequiredError('no cookie session') }
  return {
    AwsAuthenticationRequiredError,
    noCookie: vi.fn(async () => noCookie()),
    verifyMobileRequest: vi.fn(),
    repository: {
      getPublishedJob: vi.fn(async () => null),
      isJobSaved: vi.fn(async () => false),
      saveJob: vi.fn(async () => undefined),
      unsaveJob: vi.fn(async () => undefined),
      listSavedJobs: vi.fn(async () => []),
      listApplications: vi.fn(async () => []),
      withdrawApplication: vi.fn(async () => ({ jobId: '00000000-0000-4000-8000-000000000001' })),
      listJobAlerts: vi.fn(async () => []),
      createJobAlert: vi.fn(async () => undefined),
      deleteJobAlert: vi.fn(async () => undefined),
    },
    loadViewerGraphWith: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ followedIds: new Set<string>(), connections: [] as unknown[] })),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/jobs/repository', () => ({ jobsRepository: mocks.repository }))
vi.mock('@/features/network/repository', () => ({ networkRepository: { loadViewerGraphWith: mocks.loadViewerGraphWith } }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const JOB_ID = '00000000-0000-4000-8000-000000000001'
const APPLICATION_ID = '00000000-0000-4000-8000-0000000000a1'
const ALERT_ID = '00000000-0000-4000-8000-0000000000e1'
type Route = (request: Request, context: unknown) => Promise<Response>

const get = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })
const post = (path: string, body?: unknown) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method: 'POST',
  headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const id = (value: string) => ({ params: Promise.resolve({ id: value }) })

describe('production My jobs (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://seanshore.example')
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('GET /jobs/saved and /jobs/:id/save read for the member behind the bearer token', async () => {
    const saved = await import('@/app/api/mobile/v1/jobs/saved/route') as unknown as { GET: Route }
    expect(await (await saved.GET(get('jobs/saved'), undefined)).json()).toEqual({ jobs: [] })
    expect(mocks.repository.listSavedJobs).toHaveBeenCalledWith(USER.id, 100)
    const save = await import('@/app/api/mobile/v1/jobs/[id]/save/route') as unknown as { GET: Route; POST: Route }
    expect(await (await save.GET(get(`jobs/${JOB_ID}/save`), id(JOB_ID))).json()).toEqual({ saved: false })
    expect(mocks.repository.isJobSaved).toHaveBeenCalledWith(JOB_ID, USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST /jobs/:id/save unsaves as the member; saving a job that is gone is 404, not 401', async () => {
    const save = await import('@/app/api/mobile/v1/jobs/[id]/save/route') as unknown as { POST: Route }
    expect((await save.POST(post(`jobs/${JOB_ID}/save`, { saved: false }), id(JOB_ID))).status).toBe(200)
    expect(mocks.repository.unsaveJob).toHaveBeenCalledWith(JOB_ID, USER.id)
    expect((await save.POST(post(`jobs/${JOB_ID}/save`, { saved: true }), id(JOB_ID))).status).toBe(404)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /jobs/applications and POST /jobs/applications/:id/withdraw act as the member', async () => {
    const list = await import('@/app/api/mobile/v1/jobs/applications/route') as unknown as { GET: Route }
    expect(await (await list.GET(get('jobs/applications'), undefined)).json()).toEqual({ applications: [] })
    expect(mocks.repository.listApplications).toHaveBeenCalledWith(USER.id)
    const withdraw = await import('@/app/api/mobile/v1/jobs/applications/[id]/withdraw/route') as unknown as { POST: Route }
    const response = await withdraw.POST(post(`jobs/applications/${APPLICATION_ID}/withdraw`), id(APPLICATION_ID))
    expect(await response.json()).toEqual({ withdrawn: true, jobId: JOB_ID })
    expect(mocks.repository.withdrawApplication).toHaveBeenCalledWith(APPLICATION_ID, USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET and POST /jobs/alerts list, create and delete as the member', async () => {
    const alerts = await import('@/app/api/mobile/v1/jobs/alerts/route') as unknown as { GET: Route; POST: Route }
    expect(await (await alerts.GET(get('jobs/alerts'), undefined)).json()).toEqual({ alerts: [] })
    const created = await alerts.POST(post('jobs/alerts', { action: 'create', name: 'Tankers', queryString: 'q=tanker', frequency: 'daily' }), undefined)
    expect(created.status).toBe(201)
    expect(mocks.repository.createJobAlert).toHaveBeenCalledWith(USER.id, 'Tankers', expect.objectContaining({ query: 'tanker' }), 'daily')
    expect((await alerts.POST(post('jobs/alerts', { action: 'delete', alertId: ALERT_ID }), undefined)).status).toBe(200)
    expect(mocks.repository.deleteJobAlert).toHaveBeenCalledWith(ALERT_ID, USER.id)
    expect(mocks.repository.listJobAlerts).toHaveBeenCalledWith(USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /jobs/applications says whether the member may message each recruiter, read for the bearer member (parity A3)', async () => {
    const RECRUITER = '22222222-2222-4222-8222-222222222222'
    const OTHER = '33333333-3333-4333-8333-333333333333'
    const application = (recruiterProfileId: string, appId: string) => ({
      id: appId, status: 'applied', appliedAt: '2026-12-11T08:00:00.000Z', updatedAt: '2026-12-11T08:00:00.000Z', events: [],
      job: { id: JOB_ID, title: 'Chief Officer', companyName: 'Placeholder Shipping', location: null, state: 'open', recruiterProfileId },
    })
    mocks.repository.listApplications.mockResolvedValueOnce([application(RECRUITER, APPLICATION_ID), application(OTHER, ALERT_ID)] as never)
    mocks.loadViewerGraphWith.mockImplementation(async (_viewerId: unknown, ids: unknown) => ({
      followedIds: new Set<string>(),
      // Accepted with the first recruiter; only a pending request with the second.
      connections: (ids as string[])[0] === RECRUITER
        ? [{ id: 'c1', user_low_id: USER.id, user_high_id: RECRUITER, requested_by: USER.id, status: 'accepted', created_at: '', updated_at: '' }]
        : [{ id: 'c2', user_low_id: USER.id, user_high_id: OTHER, requested_by: USER.id, status: 'pending', created_at: '', updated_at: '' }],
    }))
    const list = await import('@/app/api/mobile/v1/jobs/applications/route') as unknown as { GET: Route }
    const result = await (await list.GET(get('jobs/applications'), undefined)).json() as { applications: Array<{ recruiter: unknown }> }
    expect(result.applications.map((item) => item.recruiter)).toEqual([
      { profileId: RECRUITER, canMessage: true },
      { profileId: OTHER, canMessage: false },
    ])
    expect(mocks.loadViewerGraphWith).toHaveBeenCalledWith(USER.id, [RECRUITER])
    expect(mocks.loadViewerGraphWith).toHaveBeenCalledWith(USER.id, [OTHER])
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
