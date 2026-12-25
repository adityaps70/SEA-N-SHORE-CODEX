import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { JobsRepository } from '@/features/jobs/repository'
import { parseJobSearchParams } from '@/features/jobs/search'
import type { JobAlert, JobApplication, JobListing } from '@/features/jobs/types'
import { createMobileMyJobs, describeJobAlertFilters } from './my-jobs'

const ORIGIN = 'https://seanshore.example'
const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' } as AwsVerifiedUser
const JOB_ID = '00000000-0000-4000-8000-000000000001'
const APPLICATION_ID = '00000000-0000-4000-8000-0000000000a1'
const ALERT_ID = '00000000-0000-4000-8000-0000000000e1'

function job(overrides: Partial<JobListing> = {}): JobListing {
  return {
    id: JOB_ID,
    title: 'Chief Officer',
    companyName: 'Placeholder Shipping',
    companyId: '00000000-0000-4000-8000-0000000000c1',
    companySlug: 'placeholder-shipping',
    companyLogoPath: null,
    companyLocation: 'Mumbai',
    companyAddress: null,
    companyType: 'ship_manager',
    companyVerified: true,
    recruiterVerified: true,
    location: 'Singapore',
    summary: 'Bulk carrier, 4-month contract.',
    description: 'Line one.',
    requirements: null,
    applyUntil: '2026-12-31',
    createdAt: '2026-12-10T08:00:00.000Z',
    publishedAt: '2026-12-10T09:00:00.000Z',
    domain: 'sea',
    department: 'Deck',
    rank: 'Chief Officer',
    departmentKey: 'deck',
    acceptedRoleKeys: ['chief_officer'],
    roleOtherText: null,
    minMatchToApply: 70,
    vesselTypes: ['Bulk carrier'],
    experienceMinYears: 2,
    experienceMaxYears: null,
    joiningFrom: null,
    joiningUntil: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: 'USD',
    salaryPeriod: 'month',
    regions: [],
    certificateRequirements: [],
    visaRequirements: [],
    urgent: false,
    easyApply: true,
    ...overrides,
  } as JobListing
}

const application = (overrides: Partial<JobApplication> = {}): JobApplication => ({
  id: APPLICATION_ID,
  status: 'under_review',
  appliedAt: '2026-12-11T08:00:00.000Z',
  updatedAt: '2026-12-12T08:00:00.000Z',
  coverNote: 'Available from January.',
  events: [
    { id: 'e1', status: 'applied', note: null, createdAt: '2026-12-11T08:00:00.000Z' },
    { id: 'e2', status: 'under_review', note: 'We will call you this week.', createdAt: '2026-12-12T08:00:00.000Z' },
  ],
  job: { id: JOB_ID, title: 'Chief Officer', companyName: 'Placeholder Shipping', location: 'Singapore', state: 'open', companyId: 'c1', companyLogoPath: 'x', recruiterProfileId: '22222222-2222-4222-8222-222222222222' },
  ...overrides,
})

const alert = (overrides: Partial<JobAlert> = {}): JobAlert => ({
  id: ALERT_ID,
  name: 'Chief Officer bulk',
  filters: { ...parseJobSearchParams({ rank: 'chief_officer', vessel: 'Bulk carrier' }), postedSince: '2026-12-20T00:00:00.000Z' },
  frequency: 'daily',
  enabled: true,
  createdAt: '2026-12-01T08:00:00.000Z',
  ...overrides,
})

const RECRUITER_ID = '22222222-2222-4222-8222-222222222222'

function setup(options: { published?: JobListing | null; withdrawn?: { jobId: string } | null; connected?: boolean } = {}) {
  const repository = {
    getPublishedJob: vi.fn<JobsRepository['getPublishedJob']>(async () => (options.published === undefined ? job() : options.published)),
    isJobSaved: vi.fn<JobsRepository['isJobSaved']>(async () => true),
    saveJob: vi.fn<JobsRepository['saveJob']>(async () => undefined),
    unsaveJob: vi.fn<JobsRepository['unsaveJob']>(async () => undefined),
    listSavedJobs: vi.fn<JobsRepository['listSavedJobs']>(async () => [job()]),
    listApplications: vi.fn<JobsRepository['listApplications']>(async () => [application()]),
    withdrawApplication: vi.fn<JobsRepository['withdrawApplication']>(async () => (options.withdrawn === undefined ? { jobId: JOB_ID } : options.withdrawn)),
    listJobAlerts: vi.fn<JobsRepository['listJobAlerts']>(async () => [alert()]),
    createJobAlert: vi.fn<JobsRepository['createJobAlert']>(async () => undefined),
    deleteJobAlert: vi.fn<JobsRepository['deleteJobAlert']>(async () => undefined),
  }
  const isConnected = vi.fn<(user: AwsVerifiedUser, profileId: string) => Promise<boolean>>(async () => options.connected ?? false)
  return { myJobs: createMobileMyJobs({ repository, siteOrigin: () => ORIGIN, isConnected }), repository, isConnected }
}

const post = (body: unknown, raw?: string) => new Request(`${ORIGIN}/api/mobile/v1/jobs/alerts`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ?? JSON.stringify(body),
})
async function json<T = Record<string, unknown>>(response: Response) { return response.json() as Promise<T> }

describe('saved jobs', () => {
  it('lists the member’s open saved jobs with the jobs tab’s own shape', async () => {
    const { myJobs, repository } = setup()
    const response = await myJobs.saved(USER)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(repository.listSavedJobs).toHaveBeenCalledWith(USER.id, 100)
    const { jobs } = await json<{ jobs: Array<Record<string, unknown>> }>(response)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ id: JOB_ID, title: 'Chief Officer', url: `${ORIGIN}/jobs/${JOB_ID}` })
    expect(Object.keys(jobs[0]!)).not.toContain('minMatchToApply')
  })

  it('answers whether the member saved a job', async () => {
    const { myJobs, repository } = setup()
    expect(await json(await myJobs.saveState(USER, JOB_ID))).toEqual({ saved: true })
    expect(repository.isJobSaved).toHaveBeenCalledWith(JOB_ID, USER.id)
    expect((await myJobs.saveState(USER, 'not-a-uuid')).status).toBe(404)
  })

  it('saves a published job as the member', async () => {
    const { myJobs, repository } = setup()
    const response = await myJobs.save(USER, JOB_ID, post({ saved: true }))
    expect(await json(response)).toEqual({ saved: true })
    expect(repository.saveJob).toHaveBeenCalledWith(JOB_ID, USER.id)
  })

  it('refuses to save a job the website does not show (404), but unsaving always works', async () => {
    const { myJobs, repository } = setup({ published: null })
    expect((await myJobs.save(USER, JOB_ID, post({ saved: true }))).status).toBe(404)
    expect(repository.saveJob).not.toHaveBeenCalled()
    const response = await myJobs.save(USER, JOB_ID, post({ saved: false }))
    expect(await json(response)).toEqual({ saved: false })
    expect(repository.unsaveJob).toHaveBeenCalledWith(JOB_ID, USER.id)
    expect(repository.getPublishedJob).toHaveBeenCalledTimes(1)
  })

  it('refuses a bad body (400) or a bad id (404) before touching anything', async () => {
    const { myJobs, repository } = setup()
    expect((await myJobs.save(USER, JOB_ID, post({ saved: 'yes' }))).status).toBe(400)
    expect((await myJobs.save(USER, JOB_ID, post({ saved: true, extra: 1 }))).status).toBe(400)
    expect((await myJobs.save(USER, JOB_ID, post(null, '{'))).status).toBe(400)
    expect((await myJobs.save(USER, 'x', post({ saved: true }))).status).toBe(404)
    expect(repository.saveJob).not.toHaveBeenCalled()
    expect(repository.unsaveJob).not.toHaveBeenCalled()
  })
})

describe('my applications', () => {
  it('lists the member’s applications with status labels, timeline and whether each can be withdrawn', async () => {
    const { myJobs, repository } = setup()
    const response = await myJobs.applications(USER)
    expect(repository.listApplications).toHaveBeenCalledWith(USER.id)
    expect(await json(response)).toEqual({
      applications: [{
        id: APPLICATION_ID,
        status: 'under_review',
        statusLabel: 'Under review',
        appliedAt: '2026-12-11T08:00:00.000Z',
        updatedAt: '2026-12-12T08:00:00.000Z',
        coverNote: 'Available from January.',
        canWithdraw: true,
        job: { id: JOB_ID, title: 'Chief Officer', companyName: 'Placeholder Shipping', location: 'Singapore', state: 'open' },
        events: [
          { id: 'e1', status: 'applied', statusLabel: 'Applied', note: null, createdAt: '2026-12-11T08:00:00.000Z' },
          { id: 'e2', status: 'under_review', statusLabel: 'Under review', note: 'We will call you this week.', createdAt: '2026-12-12T08:00:00.000Z' },
        ],
        // Parity A3 (added field): not connected, so the website shows "Connect first".
        recruiter: { profileId: RECRUITER_ID, canMessage: false },
      }],
    })
  })

  it('offers "Message recruiter" only to an accepted connection, asking once per recruiter for the member (parity A3)', async () => {
    const { myJobs, repository, isConnected } = setup({ connected: true })
    repository.listApplications.mockResolvedValue([application(), application({ id: '00000000-0000-4000-8000-0000000000a2' })])
    const { applications } = await json<{ applications: Array<{ recruiter: unknown }> }>(await myJobs.applications(USER))
    expect(applications.map((item) => item.recruiter)).toEqual([
      { profileId: RECRUITER_ID, canMessage: true },
      { profileId: RECRUITER_ID, canMessage: true },
    ])
    expect(isConnected).toHaveBeenCalledTimes(1)
    expect(isConnected).toHaveBeenCalledWith(USER, RECRUITER_ID)
  })

  it('says a recruiter cannot be messaged when the relationship cannot be read, and has no recruiter without a profile (parity A3)', async () => {
    const { myJobs, repository, isConnected } = setup()
    isConnected.mockRejectedValue(new Error('database down'))
    repository.listApplications.mockResolvedValue([
      application(),
      application({ id: '00000000-0000-4000-8000-0000000000a2', job: { id: JOB_ID, title: 'Chief Officer', companyName: 'Placeholder Shipping', location: null, state: 'open', recruiterProfileId: null } }),
    ])
    const response = await myJobs.applications(USER)
    expect(response.status).toBe(200)
    const { applications } = await json<{ applications: Array<{ recruiter: unknown }> }>(response)
    expect(applications.map((item) => item.recruiter)).toEqual([{ profileId: RECRUITER_ID, canMessage: false }, null])
  })

  it('says a decided application cannot be withdrawn and labels a rejection as the website does', async () => {
    const { myJobs, repository } = setup()
    repository.listApplications.mockResolvedValue([application({ status: 'rejected', events: undefined, coverNote: undefined, job: { id: JOB_ID, title: 'Chief Officer', companyName: 'Placeholder Shipping', location: null, state: 'removed' } })])
    const { applications } = await json<{ applications: Array<Record<string, unknown>> }>(await myJobs.applications(USER))
    expect(applications[0]).toMatchObject({ statusLabel: 'Not selected', canWithdraw: false, coverNote: null, events: [], job: { state: 'removed', location: null } })
  })

  it('withdraws the member’s own open application', async () => {
    const { myJobs, repository } = setup()
    expect(await json(await myJobs.withdraw(USER, APPLICATION_ID))).toEqual({ withdrawn: true, jobId: JOB_ID })
    expect(repository.withdrawApplication).toHaveBeenCalledWith(APPLICATION_ID, USER.id)
  })

  it('answers 409 when the application can no longer be withdrawn (decided, already withdrawn or not theirs)', async () => {
    const { myJobs } = setup({ withdrawn: null })
    const response = await myJobs.withdraw(USER, APPLICATION_ID)
    expect(response.status).toBe(409)
    expect(await json(response)).toEqual({ error: { code: 'conflict', message: 'This application can no longer be withdrawn.' } })
  })

  it('answers 404 for a malformed application id without a database call', async () => {
    const { myJobs, repository } = setup()
    expect((await myJobs.withdraw(USER, 'nope')).status).toBe(404)
    expect(repository.withdrawApplication).not.toHaveBeenCalled()
  })
})

describe('job alerts', () => {
  it('lists alerts with the website’s summary line and never the internal posted-since mark', async () => {
    const { myJobs, repository } = setup()
    const { alerts } = await json<{ alerts: Array<Record<string, unknown> & { filters: Record<string, unknown> }> }>(await myJobs.alerts(USER))
    expect(repository.listJobAlerts).toHaveBeenCalledWith(USER.id)
    expect(alerts[0]).toMatchObject({ id: ALERT_ID, name: 'Chief Officer bulk', summary: 'For You · Chief Officer · Bulk carrier', frequency: 'daily', enabled: true })
    expect(alerts[0]!.filters).toMatchObject({ ranks: ['chief_officer'], vesselTypes: ['Bulk carrier'], mode: 'for-you' })
    expect(alerts[0]!.filters).not.toHaveProperty('postedSince')
  })

  it('creates an alert from the jobs search with the website’s own parser and returns the new list (201)', async () => {
    const { myJobs, repository } = setup()
    const response = await myJobs.changeAlert(USER, post({ action: 'create', name: '  Chief Officer bulk ', queryString: 'q=tanker&rank=chief_officer&urgent=1', frequency: 'weekly' }))
    expect(response.status).toBe(201)
    expect(repository.createJobAlert).toHaveBeenCalledWith(
      USER.id,
      'Chief Officer bulk',
      parseJobSearchParams({ q: 'tanker', rank: 'chief_officer', urgent: '1' }),
      'weekly',
    )
    expect(await json(response)).toHaveProperty('alerts')
  })

  it('deletes the member’s alert by id', async () => {
    const { myJobs, repository } = setup()
    const response = await myJobs.changeAlert(USER, post({ action: 'delete', alertId: ALERT_ID }))
    expect(response.status).toBe(200)
    expect(repository.deleteJobAlert).toHaveBeenCalledWith(ALERT_ID, USER.id)
  })

  it('refuses names, frequencies, actions and ids the website would refuse (400), never 401', async () => {
    const { myJobs, repository } = setup()
    const bad = [
      { action: 'create', name: 'x', queryString: '', frequency: 'daily' },
      { action: 'create', name: 'Long'.repeat(40), queryString: '', frequency: 'daily' },
      { action: 'create', name: 'Valid name', queryString: 'q='.padEnd(3001, 'a'), frequency: 'daily' },
      { action: 'create', name: 'Valid name', queryString: '', frequency: 'hourly' },
      { action: 'update', alertId: ALERT_ID },
      { action: 'delete', alertId: 'nope' },
      { name: 'Valid name', queryString: '', frequency: 'daily' },
    ]
    for (const body of bad) expect((await myJobs.changeAlert(USER, post(body))).status).toBe(400)
    expect(repository.createJobAlert).not.toHaveBeenCalled()
    expect(repository.deleteJobAlert).not.toHaveBeenCalled()
  })

  it('describes filters as the website’s alerts page does', () => {
    expect(describeJobAlertFilters({ mode: 'urgent', ranks: ['not_a_key'], vesselTypes: [], regions: ['Asia'], query: 'lng' })).toBe('urgent · not_a_key · Asia · lng')
  })
})
