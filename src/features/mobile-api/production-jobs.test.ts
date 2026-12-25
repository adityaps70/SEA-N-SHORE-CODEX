import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Parity part A (jobs): the production wiring, through the real routes and the website's real Jobs list
 * (features/jobs/queries.ts, jobsQueriesFor), for a member signed in with a bearer token and no website cookie session.
 * The cookie-bound reads throw here, as they would for an app request, so a route that touched one would fail.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => { throw new AwsAuthenticationRequiredError('no cookie session') }
  return {
    AwsAuthenticationRequiredError,
    noCookie: vi.fn(async () => noCookie()),
    verifyMobileRequest: vi.fn(),
    isEnabled: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => false),
    repository: {
      searchJobs: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => [] as unknown[]),
      getCandidateProfile: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null),
      getSavedJobIds: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => [] as string[]),
      getAppliedJobIds: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => [] as string[]),
      getPublishedJob: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null as unknown),
      listSimilarJobs: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => [] as unknown[]),
    },
    dismissSuggestion: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => undefined),
    undoDismissSuggestion: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => undefined),
    incrementRankingMetric: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => undefined),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/jobs/repository', () => ({ jobsRepository: mocks.repository }))
vi.mock('@/features/ranking/switches', () => ({ rankingSwitches: { isEnabled: mocks.isEnabled }, isRankingEnabled: mocks.isEnabled }))
vi.mock('@/features/roles/catalog-runtime', () => ({ ensureRoleCatalog: async () => undefined }))
vi.mock('@/features/signals/repository', () => ({
  signalsRepository: { dismissSuggestion: mocks.dismissSuggestion, undoDismissSuggestion: mocks.undoDismissSuggestion },
  incrementRankingMetric: mocks.incrementRankingMetric,
}))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const JOB_ID = '00000000-0000-4000-8000-000000000001'
type Route = (request: Request, context: unknown) => Promise<Response>

const get = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })
const post = (path: string, body: unknown) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const id = (value: string) => ({ params: Promise.resolve({ id: value }) })

function listing(overrides: Record<string, unknown> = {}) {
  return {
    id: JOB_ID, title: 'Chief Officer', companyName: 'Placeholder Shipping', companyId: null, companySlug: null, companyLogoPath: null,
    companyVerified: false, recruiterVerified: false, location: 'Singapore', summary: 's', description: 'd', requirements: null,
    applyUntil: '2026-12-01', createdAt: '2026-11-10T08:00:00.000Z', publishedAt: '2026-11-10T08:00:00.000Z', domain: 'sea',
    department: 'Deck', rank: 'Chief Officer', departmentKey: 'deck_officers', acceptedRoleKeys: [], vesselTypes: [], experienceMinYears: null,
    experienceMaxYears: null, joiningFrom: null, joiningUntil: null, salaryMin: null, salaryMax: null, salaryCurrency: 'USD',
    salaryPeriod: 'month', regions: [], certificateRequirements: [], visaRequirements: [], urgent: false, easyApply: true,
    ...overrides,
  }
}

describe('production jobs, parity part A (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://seanshore.example')
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('GET /jobs?mode=… is the website’s Jobs list read for the member behind the bearer token', async () => {
    mocks.repository.searchJobs.mockResolvedValueOnce([listing()])
    mocks.repository.getSavedJobIds.mockResolvedValueOnce([JOB_ID])
    const route = await import('@/app/api/mobile/v1/jobs/route') as unknown as { GET: Route }
    const response = await route.GET(get('jobs?mode=sea&sort=recent'), undefined)
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result).toMatchObject({ count: 1, mode: 'sea', sort: 'recent', sortLabel: 'Newest first', canDismiss: false, nextCursor: null })
    // The website's member list shows closed jobs, labelled (switch off: up to 60, one read).
    expect(result.jobs[0]).toMatchObject({ id: JOB_ID, viewer: { saved: true, applied: false }, easyApply: true, closedReason: 'apply_by_passed' })
    expect(mocks.isEnabled).toHaveBeenCalledWith('jobs', USER.id)
    expect(mocks.repository.searchJobs.mock.calls[0]?.slice(1, 3)).toEqual([60, 0])
    expect(mocks.repository.getCandidateProfile).toHaveBeenCalledWith(USER.id)
    expect(mocks.repository.getSavedJobIds).toHaveBeenCalledWith(USER.id, [JOB_ID])
    expect(mocks.repository.getAppliedJobIds).toHaveBeenCalledWith(USER.id, [JOB_ID])
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /jobs?mode=for-you with the switch on reads the member’s ranked pool, leaving their Not interested jobs out', async () => {
    mocks.isEnabled.mockResolvedValueOnce(true)
    const route = await import('@/app/api/mobile/v1/jobs/route') as unknown as { GET: Route }
    const result = await (await route.GET(get('jobs?mode=for-you'), undefined)).json()
    expect(result).toMatchObject({ canDismiss: true, applied: [], jobs: [] })
    expect(mocks.repository.searchJobs.mock.calls[0]?.[3]).toMatchObject({ viewerId: USER.id })
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /jobs/:id adds similar jobs and opens a closed job with includeClosed=1', async () => {
    mocks.repository.getPublishedJob.mockResolvedValue(listing())
    mocks.repository.listSimilarJobs.mockResolvedValue([listing({ id: '00000000-0000-4000-8000-000000000002', applyUntil: null })])
    const route = await import('@/app/api/mobile/v1/jobs/[id]/route') as unknown as { GET: Route }
    expect((await route.GET(get(`jobs/${JOB_ID}`), id(JOB_ID))).status).toBe(404)
    const response = await route.GET(get(`jobs/${JOB_ID}?includeClosed=1`), id(JOB_ID))
    expect(response.status).toBe(200)
    const { job } = await response.json()
    expect(job).toMatchObject({ id: JOB_ID, closedReason: 'apply_by_passed', similarJobs: [{ id: '00000000-0000-4000-8000-000000000002', match: null }] })
    expect(mocks.repository.getCandidateProfile).toHaveBeenCalledWith(USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST /jobs/:id/not-interested dismisses kind job for the member, counts it, and undoes it', async () => {
    const route = await import('@/app/api/mobile/v1/jobs/[id]/not-interested/route') as unknown as { POST: Route }
    expect(await (await route.POST(post(`jobs/${JOB_ID}/not-interested`, { dismissed: true }), id(JOB_ID))).json()).toEqual({ jobId: JOB_ID, dismissed: true })
    expect(mocks.dismissSuggestion).toHaveBeenCalledWith(USER.id, 'job', JOB_ID)
    expect(mocks.incrementRankingMetric).toHaveBeenCalledWith('jobs.not_interested')
    expect(await (await route.POST(post(`jobs/${JOB_ID}/not-interested`, { dismissed: false }), id(JOB_ID))).json()).toEqual({ jobId: JOB_ID, dismissed: false })
    expect(mocks.undoDismissSuggestion).toHaveBeenCalledWith(USER.id, 'job', JOB_ID)
    expect(mocks.incrementRankingMetric).toHaveBeenCalledTimes(1)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('a failure is never 401: the website’s words with 500', async () => {
    mocks.dismissSuggestion.mockRejectedValueOnce(new Error('down'))
    const route = await import('@/app/api/mobile/v1/jobs/[id]/not-interested/route') as unknown as { POST: Route }
    const response = await route.POST(post(`jobs/${JOB_ID}/not-interested`, { dismissed: true }), id(JOB_ID))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: { code: 'server_error', message: 'We could not hide this suggestion. Please try again.' } })
  })
})
