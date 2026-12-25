import { describe, expect, it, vi } from 'vitest'
import { VESSEL_TYPES } from '@/features/jobs/catalog'
import { jobMatchDisplay } from '@/features/jobs/match-display'
import { memberJobMatch } from '@/features/jobs/member-match'
import type { createJobsQueries } from '@/features/jobs/queries'
import type { JobsRepository } from '@/features/jobs/repository'
import { parseJobSearchParams } from '@/features/jobs/search'
import type { JobCandidateProfile, JobListing } from '@/features/jobs/types'
import {
  createMobileJobs,
  decodeJobsCursor,
  decodeJobsDiscoveryCursor,
  encodeJobsCursor,
  encodeJobsDiscoveryCursor,
  jobsDiscoveryFingerprint,
  jobsFilterFingerprint,
  toMobileJobDetail,
  toMobileJobSummary,
} from './jobs'

const ORIGIN = 'https://seanshore.example'
const NOW = new Date('2026-12-15T09:00:00.000Z')
const USER = { id: '00000000-0000-4000-8000-0000000000a1', cognitoSub: 'sub-1', email: 'member@example.com' }

/** A Chief Officer whose Maritime Passport fits job(n) (Bulk Carrier, Asia, 7 years). */
const SEAFARER: JobCandidateProfile = {
  persona: 'seafarer',
  roleKey: 'chief_officer',
  rank: 'Chief Officer',
  sailingExperienceYears: 7,
  vesselTypes: ['Bulk Carrier'],
  vesselTypeCodes: ['bulk_carrier'],
  tradingAreas: ['Asia'],
  availability: null,
  certificates: [{ name: 'COC: Chief Mate', expiresAt: '2028-01-01', verified: true }],
  visas: [],
  shoreCareerPreference: false,
  skills: [],
}
/** A Third Engineer: a Low match (round 12), not eligible (matching v2). */
const ENGINEER: JobCandidateProfile = {
  persona: 'seafarer',
  roleKey: 'third_engineer',
  rank: 'Third Engineer',
  sailingExperienceYears: 1,
  vesselTypes: ['Oil Tanker'],
  tradingAreas: [],
  availability: null,
  certificates: [],
  visas: [],
  shoreCareerPreference: false,
  skills: [],
}

function job(index: number, overrides: Partial<JobListing> = {}): JobListing {
  const id = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
  return {
    id,
    title: `Chief Officer ${index}`,
    companyName: 'Placeholder Shipping',
    companyId: '00000000-0000-4000-8000-0000000000c1',
    companySlug: 'placeholder-shipping',
    companyLogoPath: 'companies/c1/logo-v3.webp',
    companyLocation: 'Mumbai',
    companyAddress: { street: '1 Harbour Road', locality: 'Mumbai', postalCode: '400001', country: 'IN' },
    companyType: 'ship_manager',
    companyVerified: true,
    recruiterVerified: true,
    location: 'Singapore',
    summary: 'Bulk carrier, 4-month contract.',
    description: 'Line one.\nLine two.',
    requirements: 'COC Chief Mate',
    applyUntil: '2026-12-31',
    createdAt: '2026-12-10T08:00:00.000Z',
    publishedAt: '2026-12-10T09:00:00.000Z',
    domain: 'sea',
    department: 'Deck',
    rank: 'Chief Officer',
    departmentKey: 'deck_officers',
    acceptedRoleKeys: ['chief_officer'],
    roleOtherText: null,
    minMatchToApply: 70,
    vesselTypes: ['Bulk Carrier'],
    experienceMinYears: 2,
    experienceMaxYears: null,
    joiningFrom: '2027-01-05',
    joiningUntil: null,
    salaryMin: 9000,
    salaryMax: 10000,
    salaryCurrency: 'USD',
    salaryPeriod: 'month',
    regions: ['Asia'],
    certificateRequirements: ['COC: Chief Mate'],
    visaRequirements: [],
    urgent: false,
    easyApply: true,
    vesselTypeCodes: ['bulk_carrier'],
    certificateList: [{ name: 'COC: Chief Mate', code: 'coc_cm', required: true }],
    visaList: [{ name: 'US C1/D', required: false }, { name: 'N/A', required: false }],
    ...overrides,
  }
}

type Discovery = Awaited<ReturnType<ReturnType<typeof createJobsQueries>['getJobsDiscovery']>>

function setup(options: { rows?: JobListing[]; detail?: JobListing | null; profile?: JobCandidateProfile | null; v2?: boolean; similar?: JobListing[]; discovery?: Partial<Discovery> } = {}) {
  const repository = {
    searchJobs: vi.fn<JobsRepository['searchJobs']>(async () => options.rows ?? [job(1)]),
    getPublishedJob: vi.fn<JobsRepository['getPublishedJob']>(async () => (options.detail === undefined ? job(1) : options.detail)),
    getCandidateProfile: vi.fn<JobsRepository['getCandidateProfile']>(async () => options.profile ?? null),
    listSimilarJobs: vi.fn<JobsRepository['listSimilarJobs']>(async () => options.similar ?? []),
  }
  const matchingV2 = vi.fn<(profileId: string) => Promise<boolean>>(async () => options.v2 ?? false)
  const ensureRoleCatalog = vi.fn(async () => undefined)
  const discover = vi.fn(async (_user: unknown, params: Record<string, string | string[] | undefined>): Promise<Discovery> => ({
    filters: parseJobSearchParams(params),
    items: [],
    profileReady: true,
    version: 1,
    page: 1,
    hasMore: false,
    applied: [],
    ...options.discovery,
  } as Discovery))
  const dismissJob = vi.fn(async () => undefined)
  const undoDismissJob = vi.fn(async () => undefined)
  const countNotInterested = vi.fn()
  return {
    jobs: createMobileJobs({ repository, siteOrigin: () => ORIGIN, matchingV2, ensureRoleCatalog, discover, dismissJob, undoDismissJob, countNotInterested, now: () => NOW }),
    repository,
    matchingV2,
    ensureRoleCatalog,
    discover,
    dismissJob,
    undoDismissJob,
    countNotInterested,
  }
}

const request = (query = '') => new Request(`https://internal:3000/api/mobile/v1/jobs${query}`)
async function body<T>(response: Response) { return response.json() as Promise<T> }

const SUMMARY_KEYS = ['applyBy', 'domain', 'employmentType', 'id', 'location', 'match', 'organization', 'postedAt', 'rank', 'salary', 'title', 'url', 'urgent'].sort()
// similarJobs: added by parity part A3 (24 Dec 2026).
const DETAIL_KEYS = [...SUMMARY_KEYS, 'applyUrl', 'matchDetail', 'certificates', 'department', 'description', 'experienceMaxYears', 'experienceMinYears', 'joiningFrom', 'joiningUntil', 'recruiterVerified', 'regions', 'requirements', 'similarJobs', 'summary', 'vesselTypes', 'visas'].sort()
/** Never sent to the app: recruiter-only, the minimum-match gate, member ids, addresses and anything about plans. */
const FORBIDDEN = /applicant|minMatch|minimum|gate|parts|criteria|companyId|createdBy|recruiterProfileId|address|email|phone|plan|pro\b|upgrade|price|logoPath|storage|acceptedRoleKeys|easyApply/i

function allKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(allKeys)
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => [key, ...allKeys(item)])
  return []
}

describe('GET /api/mobile/v1/jobs', () => {
  it('lists open jobs newest first with the website’s own query (published, visible, still taking applications)', async () => {
    const { jobs, repository } = setup()
    const response = await jobs.list(USER, request())
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(repository.searchJobs).toHaveBeenCalledTimes(1)
    const [filters, limit, offset, pool, options] = repository.searchJobs.mock.calls[0]!
    expect(filters).toMatchObject({ query: '', sort: 'recent', mode: 'for-you', postedWithinDays: null, verifiedOnly: false })
    expect([limit, offset, pool]).toEqual([21, 0, undefined])
    expect(options).toEqual({ liveOnly: true })
    const result = await body<{ jobs: Record<string, unknown>[]; nextCursor: string | null }>(response)
    expect(result.nextCursor).toBeNull()
    expect(result.jobs).toHaveLength(1)
  })

  it('answers only the listed summary fields, with absolute website links', async () => {
    const { jobs } = setup()
    const result = await body<{ jobs: Record<string, unknown>[] }>(await jobs.list(USER, request()))
    const summary = result.jobs[0]!
    expect(Object.keys(summary).sort()).toEqual(SUMMARY_KEYS)
    expect(Object.keys(summary.organization as object).sort()).toEqual(['logoUrl', 'name', 'slug', 'verified'])
    expect(allKeys(result).filter((key) => FORBIDDEN.test(key))).toEqual([])
    expect(summary).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      title: 'Chief Officer 1',
      organization: {
        name: 'Placeholder Shipping',
        slug: 'placeholder-shipping',
        logoUrl: expect.stringMatching(/^https:\/\/seanshore\.example\/api\/public\/company-logo\/00000000-0000-4000-8000-0000000000c1\?v=/),
        verified: true,
      },
      location: 'Singapore',
      domain: 'sea',
      employmentType: 'contract',
      rank: 'Chief Officer',
      salary: expect.stringContaining('10,000'),
      urgent: false,
      postedAt: '2026-12-10T09:00:00.000Z',
      applyBy: '2026-12-31',
      url: 'https://seanshore.example/jobs/00000000-0000-4000-8000-000000000001',
      // No Maritime Passport: no badge, as on the website.
      match: null,
    })
    expect(JSON.stringify(result)).not.toContain('companies/c1/logo')
    expect(JSON.stringify(result)).not.toContain('internal:3000')
  })

  it('leaves out an unverified organization’s logo (the app cannot use the signed-in logo route)', async () => {
    const { jobs } = setup({ rows: [job(1, { companyVerified: false }), job(2, { companyId: null, companySlug: null, companyLogoPath: null })] })
    const result = await body<{ jobs: Array<{ organization: Record<string, unknown> }> }>(await jobs.list(USER, request()))
    expect(result.jobs[0]!.organization).toEqual({ name: 'Placeholder Shipping', slug: 'placeholder-shipping', logoUrl: null, verified: false })
    expect(result.jobs[1]!.organization).toMatchObject({ slug: null, logoUrl: null })
  })

  it('pages with an opaque cursor holding the last job shown', async () => {
    const rows = Array.from({ length: 21 }, (_, index) => job(index + 1))
    const { jobs, repository } = setup({ rows })
    const first = await body<{ jobs: Array<{ id: string }>; nextCursor: string }>(await jobs.list(USER, request()))
    expect(first.jobs).toHaveLength(20)
    expect(decodeJobsCursor(first.nextCursor)).toEqual({ v: 1, after: rows[19]!.id })

    repository.searchJobs.mockResolvedValueOnce([job(30)])
    const second = await body<{ jobs: Array<{ id: string }>; nextCursor: string | null }>(await jobs.list(USER, request(`?cursor=${first.nextCursor}`)))
    expect(repository.searchJobs.mock.calls[1]?.[4]).toEqual({ liveOnly: true, afterJobId: rows[19]!.id })
    expect(second.nextCursor).toBeNull()
  })

  it.each([
    ['not-a-token'],
    [''],
    [encodeJobsCursor({ v: 1, after: 'not-a-uuid' } as never)],
    [Buffer.from(JSON.stringify({ v: 2, after: '00000000-0000-4000-8000-000000000001' })).toString('base64url')],
    [Buffer.from(JSON.stringify({ v: 1, after: '00000000-0000-4000-8000-000000000001', offset: 5 })).toString('base64url')],
    ['x'.repeat(500)],
  ])('refuses a bad cursor %# with 400 invalid_request', async (cursor) => {
    const { jobs, repository } = setup()
    const response = await jobs.list(USER, request(`?cursor=${encodeURIComponent(cursor)}`))
    expect(response.status).toBe(400)
    expect((await body<{ error: { code: string } }>(response)).error.code).toBe('invalid_request')
    expect(repository.searchJobs).not.toHaveBeenCalled()
  })

  it('searches with the website’s search words, and refuses an over-long search', async () => {
    const { jobs, repository } = setup()
    await jobs.list(USER, request('?q=%20chief%20officer%20'))
    expect(repository.searchJobs.mock.calls[0]?.[0]).toMatchObject({ query: 'chief officer', sort: 'recent' })
    const long = await jobs.list(USER, request(`?q=${'a'.repeat(121)}`))
    expect(long.status).toBe(400)
    expect(repository.searchJobs).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/mobile/v1/jobs/:id', () => {
  it('shows an open job with plain-text description and the website page to apply on', async () => {
    const { jobs, repository } = setup()
    const response = await jobs.byId(USER, '00000000-0000-4000-8000-000000000001')
    expect(response.status).toBe(200)
    expect(repository.getPublishedJob).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000001')
    const result = await body<{ job: Record<string, unknown> }>(response)
    expect(Object.keys(result)).toEqual(['job'])
    expect(Object.keys(result.job).sort()).toEqual(DETAIL_KEYS)
    expect(allKeys(result).filter((key) => FORBIDDEN.test(key))).toEqual([])
    expect(result.job).toMatchObject({
      description: 'Line one.\nLine two.',
      requirements: 'COC Chief Mate',
      certificates: ['COC: Chief Mate'],
      visas: ['US C1/D'],
      url: 'https://seanshore.example/jobs/00000000-0000-4000-8000-000000000001',
      applyUrl: 'https://seanshore.example/jobs/00000000-0000-4000-8000-000000000001',
    })
    expect(JSON.stringify(result)).not.toMatch(/Harbour Road|400001|ship_manager|chief_officer/)
  })

  it.each([
    ['missing, deleted, unpublished or hidden (the website’s query finds nothing)', null],
    ['past its apply-by date', job(1, { applyUntil: '2026-12-14' })],
    ['past its joining window', job(1, { applyUntil: null, joiningFrom: '2026-12-01', joiningUntil: '2026-12-10' })],
  ])('is not found when %s', async (_label, detail) => {
    const { jobs } = setup({ detail })
    const response = await jobs.byId(USER, '00000000-0000-4000-8000-000000000001')
    expect(response.status).toBe(404)
    expect(await body(response)).toEqual({ error: { code: 'not_found', message: 'This job isn’t available any more.' } })
  })

  it('does not reach the database for an id that is not a job id', async () => {
    const { jobs, repository } = setup()
    expect((await jobs.byId(USER, '../admin')).status).toBe(404)
    expect((await jobs.byId(USER, '')).status).toBe(404)
    expect(repository.getPublishedJob).not.toHaveBeenCalled()
  })

  it('stays open on its last apply-by day', async () => {
    const { jobs } = setup({ detail: job(1, { applyUntil: '2026-12-15' }) })
    expect((await jobs.byId(USER, '00000000-0000-4000-8000-000000000001')).status).toBe(200)
    expect(toMobileJobDetail(job(1, { domain: 'shore' }), ORIGIN).employmentType).toBe('full_time')
  })
})

describe('Maritime Match', () => {
  const JOB_ID = '00000000-0000-4000-8000-000000000001'
  type Match = { score: number; label: string; band: string; showPercent: boolean; eligible: boolean }
  type Detail = { match: Match | null; matchDetail: { reasons: string[]; checks: Array<Record<string, string | null>>; notice: string | null } | null }

  it('reads the member’s own Maritime Passport and matching version, as the website’s job pages do', async () => {
    const { jobs, repository, matchingV2 } = setup({ profile: SEAFARER })
    await jobs.list(USER, request())
    await jobs.byId(USER, JOB_ID)
    expect(repository.getCandidateProfile.mock.calls).toEqual([[USER.id], [USER.id]])
    expect(matchingV2.mock.calls).toEqual([[USER.id], [USER.id]])
  })

  it('shows the website’s badge text and score on the list and the job (round 12: "Strong match · 100%")', async () => {
    // Round 12 now reads certificates by code, as matching v2 does (#762): the member's CoC carries the job's code.
    const HOLDER: JobCandidateProfile = { ...SEAFARER, certificates: [{ name: 'COC: Chief Mate', code: 'coc_cm', expiresAt: '2028-01-01', verified: true }] }
    const { jobs } = setup({ profile: HOLDER })
    const website = jobMatchDisplay(memberJobMatch(job(1), HOLDER, false).match)!
    const expected = { score: website.score, label: website.text, band: website.band, showPercent: true, eligible: true }
    expect(expected).toEqual({ score: 100, label: 'Strong match · 100%', band: 'strong', showPercent: true, eligible: true })
    const list = await body<{ jobs: Array<{ match: Match | null }> }>(await jobs.list(USER, request()))
    expect(list.jobs[0]!.match).toEqual(expected)
    const detail = await body<{ job: Detail }>(await jobs.byId(USER, JOB_ID))
    expect(detail.job.match).toEqual(expected)
    expect(detail.job.matchDetail).toEqual({
      reasons: memberJobMatch(job(1), HOLDER, false).match!.reasons,
      checks: [],
      notice: null,
    })
    expect(detail.job.matchDetail!.reasons).toContain('Your rank (Chief Officer) is one this job accepts')
  })

  it('shows matching v2 as a band without a percentage, with the explained checks', async () => {
    const { jobs } = setup({ profile: SEAFARER, v2: true })
    const list = await body<{ jobs: Array<{ match: Match | null }> }>(await jobs.list(USER, request()))
    expect(list.jobs[0]!.match).toEqual({ score: 68, label: 'Good match', band: 'good', showPercent: false, eligible: true })
    const detail = await body<{ job: Detail }>(await jobs.byId(USER, JOB_ID))
    expect(detail.job.matchDetail!.checks).toEqual([
      { text: 'Certificate: COC: Chief Mate', label: 'Certificate', required: 'COC: Chief Mate', yours: 'Not on your profile' },
    ])
  })

  it('leaves a Low match off the list (no badge there) but shows it on the job with what to check', async () => {
    const { jobs } = setup({ profile: ENGINEER })
    const list = await body<{ jobs: Array<{ match: Match | null }> }>(await jobs.list(USER, request()))
    expect(list.jobs[0]!.match).toBeNull()
    const detail = await body<{ job: Detail }>(await jobs.byId(USER, JOB_ID))
    expect(detail.job.match).toEqual({ score: 0, label: 'Low match', band: 'low', showPercent: true, eligible: true })
    expect(detail.job.matchDetail!.reasons).toEqual([])
    expect(detail.job.matchDetail!.checks.map((check) => check.label)).toEqual(['Rank / role', 'Sea time', 'Vessel type', 'Certificate'])
    expect(detail.job.matchDetail!.checks[0]).toEqual({ text: 'Rank / role: Chief Officer', label: 'Rank / role', required: 'Chief Officer', yours: 'Third Engineer (3rd Engineer)' })
  })

  it('shows "Not eligible: …" on the list and the job (matching v2)', async () => {
    const { jobs } = setup({ profile: ENGINEER, v2: true })
    const list = await body<{ jobs: Array<{ match: Match | null }> }>(await jobs.list(USER, request()))
    expect(list.jobs[0]!.match).toMatchObject({ label: 'Not eligible: needs Chief Officer', eligible: false, showPercent: false })
  })

  it('never sends the employer’s minimum match, not even inside the "Not eligible" text', async () => {
    const profile: JobCandidateProfile = { ...SEAFARER, vesselTypes: ['Oil Tanker'], vesselTypeCodes: ['oil_tanker'], tradingAreas: [] }
    const strict = job(1, { minMatchToApply: 95 })
    // The website's own text names it…
    expect(jobMatchDisplay(memberJobMatch(strict, profile, true).match)!.text).toBe('Not eligible: below this job’s minimum match (95%)')
    const { jobs } = setup({ profile, v2: true, rows: [strict], detail: strict })
    const list = await body<{ jobs: Array<{ match: Match | null }> }>(await jobs.list(USER, request()))
    const detail = await body<{ job: Detail }>(await jobs.byId(USER, JOB_ID))
    // …the app's does not.
    expect(list.jobs[0]!.match).toMatchObject({ label: 'Not eligible: below this job’s minimum match', eligible: false })
    expect(detail.job.match!.label).toBe('Not eligible: below this job’s minimum match')
    expect(JSON.stringify([list, detail])).not.toMatch(/95/)
    expect(allKeys([list, detail]).filter((key) => FORBIDDEN.test(key))).toEqual([])
  })

  it('shows the website’s quiet notice when there is no score (a sea job and a profile type not matched for it)', async () => {
    const enthusiast: JobCandidateProfile = { ...ENGINEER, persona: 'maritime_enthusiast' as JobCandidateProfile['persona'], roleKey: null, rank: null }
    const { jobs } = setup({ profile: enthusiast })
    const detail = await body<{ job: Detail }>(await jobs.byId(USER, JOB_ID))
    expect(detail.job.match).toBeNull()
    expect(detail.job.matchDetail).toEqual({ reasons: [], checks: [], notice: 'Sea-going role. Your profile type is Maritime Enthusiast.' })
  })

  it('has no match without a Maritime Passport, and treats a failed switch read as matching v1', async () => {
    const { jobs, matchingV2 } = setup({ profile: null })
    matchingV2.mockRejectedValue(new Error('down'))
    const detail = await body<{ job: Detail }>(await jobs.byId(USER, JOB_ID))
    expect(detail.job).toMatchObject({ match: null, matchDetail: null })
  })
})

describe('GET /api/mobile/v1/jobs filters', () => {
  it('passes rank and vesselType (repeated or comma-separated) through the website’s parser', async () => {
    const { jobs, repository, ensureRoleCatalog } = setup()
    await jobs.list(USER, request('?rank=chief_officer,master&rank=second_officer&vesselType=Bulk%20Carrier,Oil%20Tanker&vesselType=LNG'))
    expect(ensureRoleCatalog).toHaveBeenCalled()
    expect(repository.searchJobs.mock.calls[0]?.[0]).toMatchObject({
      sort: 'recent',
      ranks: ['chief_officer', 'master', 'second_officer'],
      vesselTypes: ['Bulk Carrier', 'Oil Tanker', 'LNG'],
    })
  })

  it('converts an older rank name and drops unknown rank text, as the website does', async () => {
    const { jobs, repository } = setup()
    await jobs.list(USER, request('?rank=Chief%20Officer&rank=not-a-rank'))
    expect(repository.searchJobs.mock.calls[0]?.[0]).toMatchObject({ ranks: ['chief_officer'] })
  })

  it('refuses an over-long filter value before the database', async () => {
    const { jobs, repository } = setup()
    const response = await jobs.list(USER, request(`?vesselType=${'a'.repeat(101)}`))
    expect(response.status).toBe(400)
    expect((await body<{ error: { code: string } }>(response)).error.code).toBe('invalid_request')
    expect(repository.searchJobs).not.toHaveBeenCalled()
  })

  it('ties the cursor to its filters, and refuses it with other filters', async () => {
    const rows = Array.from({ length: 21 }, (_, index) => job(index + 1))
    const { jobs, repository } = setup({ rows })
    const first = await body<{ nextCursor: string }>(await jobs.list(USER, request('?rank=chief_officer&vesselType=Bulk%20Carrier')))
    const token = decodeJobsCursor(first.nextCursor)!
    expect(token).toEqual({ v: 1, after: rows[19]!.id, f: jobsFilterFingerprint({ query: '', ranks: ['chief_officer'], vesselTypes: ['Bulk Carrier'] }) })

    // The same filters (in any order or spelling the parser accepts): the next page.
    repository.searchJobs.mockResolvedValueOnce([job(30)])
    const same = await jobs.list(USER, request(`?vesselType=Bulk%20Carrier&rank=Chief%20Officer&cursor=${first.nextCursor}`))
    expect(same.status).toBe(200)
    expect(repository.searchJobs.mock.calls[1]?.[4]).toEqual({ liveOnly: true, afterJobId: rows[19]!.id })

    for (const other of ['', '?rank=master', '?rank=chief_officer', '?q=bulk&rank=chief_officer&vesselType=Bulk%20Carrier']) {
      const separator = other ? '&' : '?'
      const response = await jobs.list(USER, request(`${other}${separator}cursor=${first.nextCursor}`))
      expect(response.status, other).toBe(400)
      expect((await body<{ error: { code: string } }>(response)).error.code).toBe('invalid_request')
    }
    expect(repository.searchJobs).toHaveBeenCalledTimes(2)
  })

  it('refuses an unfiltered cursor once filters are added, and a search cursor without its search', async () => {
    const rows = Array.from({ length: 21 }, (_, index) => job(index + 1))
    const { jobs } = setup({ rows })
    const plain = await body<{ nextCursor: string }>(await jobs.list(USER, request()))
    expect(decodeJobsCursor(plain.nextCursor)).toEqual({ v: 1, after: rows[19]!.id })
    expect((await jobs.list(USER, request(`?rank=master&cursor=${plain.nextCursor}`))).status).toBe(400)
    const searched = await body<{ nextCursor: string }>(await jobs.list(USER, request('?q=chief')))
    expect((await jobs.list(USER, request(`?cursor=${searched.nextCursor}`))).status).toBe(400)
    expect((await jobs.list(USER, request(`?q=chief&cursor=${searched.nextCursor}`))).status).toBe(200)
  })
})

describe('GET /api/mobile/v1/jobs/filters', () => {
  it('answers the website’s Rank (department by department, no "Other") and Vessel type choices', async () => {
    const { jobs, ensureRoleCatalog, repository } = setup()
    const response = await jobs.filters()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(ensureRoleCatalog).toHaveBeenCalled()
    const result = await body<{ ranks: Array<{ value: string; label: string; department: string }>; vesselTypes: Array<{ value: string; label: string }> }>(response)
    // departments, certificates, sortOptions, joiningWindows, modes and each rank's departmentKey: added by parity part A1.
    expect(Object.keys(result).sort()).toEqual(['certificates', 'departments', 'joiningWindows', 'modes', 'ranks', 'sortOptions', 'vesselTypes'])
    expect(result.ranks).toContainEqual({ value: 'chief_officer', label: 'Chief Officer', department: 'Deck officers', departmentKey: 'deck_officers' })
    expect(result.ranks.some((rank) => rank.value.startsWith('other_'))).toBe(false)
    expect(new Set(result.ranks.map((rank) => rank.value)).size).toBe(result.ranks.length)
    expect(result.vesselTypes).toEqual(VESSEL_TYPES.map((vessel) => ({ value: vessel, label: vessel })))
    expect(repository.searchJobs).not.toHaveBeenCalled()
  })
})

/** Parity part A (owner's finish plan, 24 Dec 2026): the website's Jobs list, Not interested and the job page extras. */
describe('GET /api/mobile/v1/jobs without the new query names (old app builds)', () => {
  it('answers byte for byte as before: the newest-first live list, never the website discovery', async () => {
    const rows = Array.from({ length: 21 }, (_, index) => job(index + 1))
    const { jobs, repository, discover } = setup({ rows })
    for (const query of ['', '?q=chief&rank=chief_officer&vesselType=Bulk%20Carrier', '?page=2&includeClosed=1']) {
      repository.searchJobs.mockClear()
      const response = await jobs.list(USER, request(query))
      expect(response.status).toBe(200)
      const params = new URL(request(query).url).searchParams
      const filters = parseJobSearchParams({ q: params.get('q') ?? '', rank: params.getAll('rank'), vessel: params.getAll('vesselType'), sort: 'recent' })
      const fingerprint = jobsFilterFingerprint(filters)
      // What the server answered before parity part A, built the same way, key order included.
      const before = JSON.stringify({
        jobs: rows.slice(0, 20).map((item) => toMobileJobSummary(item, ORIGIN, null)),
        nextCursor: encodeJobsCursor({ v: 1, after: rows[19]!.id, ...(fingerprint ? { f: fingerprint } : {}) }),
      })
      expect(await response.text()).toBe(before)
      expect(repository.searchJobs.mock.calls[0]?.[4]).toEqual({ liveOnly: true })
    }
    expect(discover).not.toHaveBeenCalled()
  })

  it('keeps the v1 cursor strict: a discovery (v2) cursor is expired there', async () => {
    const { jobs, repository } = setup()
    const v2 = encodeJobsDiscoveryCursor({ v: 2, page: 2, f: 'abcdefghijklmnop' })
    expect(decodeJobsCursor(v2)).toBeNull()
    const response = await jobs.list(USER, request(`?cursor=${v2}`))
    expect(response.status).toBe(400)
    expect(await body(response)).toEqual({ error: { code: 'invalid_request', message: 'This page of jobs has expired. Pull to refresh.' } })
    expect(repository.searchJobs).not.toHaveBeenCalled()
  })
})

describe('GET /api/mobile/v1/jobs with the website’s query names (parity A1)', () => {
  const OPEN = job(1, { easyApply: true })
  const CLOSED = job(2, { applyUntil: '2026-12-14', easyApply: false })
  const PAST_JOINING = job(3, { applyUntil: null, joiningFrom: '2026-12-01', joiningUntil: '2026-12-10' })
  const item = (listing: JobListing, extra: { isSaved?: boolean; alreadyApplied?: boolean; profile?: JobCandidateProfile | null; v2?: boolean } = {}) => ({
    job: listing,
    isSaved: extra.isSaved ?? false,
    alreadyApplied: extra.alreadyApplied ?? false,
    ...memberJobMatch(listing, extra.profile ?? null, extra.v2 ?? false),
  })

  it('hands every website name to the website’s own list for this member, after loading added ranks', async () => {
    const { jobs, discover, repository, ensureRoleCatalog } = setup()
    const query = '?q=chief&mode=sea&sort=salary&department=deck_officers&region=Asia&joining=30&certificate=GMDSS&experience=5'
      + '&salaryMin=1000&salaryMax=9000&verified=1&easyApply=1&urgent=1&postedWithin=14&rank=chief_officer&vesselType=Bulk%20Carrier'
    const response = await jobs.list(USER, request(query))
    expect(response.status).toBe(200)
    expect(ensureRoleCatalog).toHaveBeenCalled()
    expect(discover).toHaveBeenCalledTimes(1)
    const [member, raw] = discover.mock.calls[0]!
    expect(member).toBe(USER)
    expect(raw.page).toBeUndefined()
    expect(parseJobSearchParams(raw)).toEqual({
      query: 'chief', mode: 'sea', sort: 'salary', department: 'deck_officers', ranks: ['chief_officer'], vesselTypes: ['Bulk Carrier'],
      regions: ['Asia'], certificates: ['GMDSS'], minExperienceYears: 5, joiningWithinDays: 30, salaryMin: 1000, salaryMax: 9000,
      verifiedOnly: true, urgentOnly: true, easyApplyOnly: true, postedWithinDays: 14,
    })
    // The newest-first list is not read at all.
    expect(repository.searchJobs).not.toHaveBeenCalled()
  })

  it('answers the website’s rows: saved and applied, Easy Apply, closed jobs labelled, the list badge', async () => {
    const { jobs } = setup({ discovery: { items: [item(OPEN, { isSaved: true, profile: SEAFARER }), item(CLOSED, { alreadyApplied: true }), item(PAST_JOINING)], profileReady: false } })
    const response = await jobs.list(USER, request('?mode=for-you'))
    const result = await body<Record<string, unknown> & { jobs: Array<Record<string, unknown>> }>(response)
    expect(Object.keys(result).sort()).toEqual(['applied', 'canDismiss', 'count', 'jobs', 'mode', 'nextCursor', 'profileReady', 'sort', 'sortLabel'])
    expect(result).toMatchObject({ applied: [], count: 3, mode: 'for-you', sort: 'recommended', sortLabel: 'Recommended', canDismiss: false, profileReady: false, nextCursor: null })
    expect(result.jobs[0]).toEqual({
      ...toMobileJobSummary(OPEN, ORIGIN, memberJobMatch(OPEN, SEAFARER, false).match),
      viewer: { saved: true, applied: false },
      easyApply: true,
      closedReason: null,
    })
    expect(result.jobs[0]!.match).toMatchObject({ label: expect.stringContaining('match') })
    expect(result.jobs[1]).toMatchObject({ viewer: { saved: false, applied: true }, easyApply: false, closedReason: 'apply_by_passed' })
    expect(result.jobs[2]).toMatchObject({ closedReason: 'joining_passed' })
    expect(JSON.stringify(result)).not.toMatch(/minMatch|acceptedRoleKeys|companies\/c1\/logo|Harbour Road/)
  })

  it('switch off: the website’s single list of up to 60, no paging and no "Not interested"', async () => {
    const rows = Array.from({ length: 60 }, (_, index) => item(job(index + 1)))
    const { jobs } = setup({ discovery: { items: rows, version: 1, hasMore: false } })
    const result = await body<{ jobs: unknown[]; count: number; nextCursor: string | null; canDismiss: boolean }>(await jobs.list(USER, request('?mode=for-you&sort=best')))
    expect(result).toMatchObject({ count: 60, nextCursor: null, canDismiss: false })
    expect(result.jobs).toHaveLength(60)
  })

  it('switch on, ranked sort: "Not interested", "Applied (n)" on page 1, and a v2 cursor tied to every filter', async () => {
    const applied = [item(job(9), { alreadyApplied: true })]
    const { jobs, discover } = setup({ discovery: { items: [item(OPEN)], applied, version: 2, hasMore: true, page: 1 } })
    const first = await body<{ applied: Array<Record<string, unknown>>; canDismiss: boolean; nextCursor: string }>(await jobs.list(USER, request('?mode=for-you&region=Asia')))
    expect(first.canDismiss).toBe(true)
    expect(first.applied).toEqual([expect.objectContaining({ id: job(9).id, viewer: { saved: false, applied: true } })])
    const token = decodeJobsDiscoveryCursor(first.nextCursor)
    expect(token).toEqual({ v: 2, page: 2, f: jobsDiscoveryFingerprint(parseJobSearchParams({ q: '', mode: 'for-you', region: ['Asia'] })) })

    discover.mockClear()
    const second = await jobs.list(USER, request(`?region=Asia&mode=for-you&cursor=${first.nextCursor}`))
    expect(second.status).toBe(200)
    expect(discover.mock.calls[0]?.[1].page).toBe('2')

    for (const other of ['?mode=for-you&region=Europe', '?mode=sea&region=Asia', '?mode=for-you&region=Asia&sort=salary', '?mode=for-you&region=Asia&verified=1']) {
      const changed = await jobs.list(USER, request(`${other}&cursor=${first.nextCursor}`))
      expect(changed.status).toBe(400)
      expect(await body(changed)).toEqual({ error: { code: 'invalid_request', message: 'The filters changed. Pull to refresh.' } })
    }
  })

  it('switch on, other sorts: no "Not interested", paged by the website', async () => {
    const { jobs } = setup({ discovery: { items: [item(OPEN)], version: 2, hasMore: false, page: 3 } })
    const result = await body<{ canDismiss: boolean; nextCursor: string | null; sortLabel: string }>(await jobs.list(USER, request('?mode=sea&sort=joining')))
    expect(result).toEqual(expect.objectContaining({ canDismiss: false, nextCursor: null, sortLabel: 'Joining soonest' }))
  })

  it.each([
    ['recommended', 'for-you', 'Recommended'],
    ['best', 'sea', 'Best match'],
    ['recent', 'shore', 'Newest first'],
    ['joining', 'urgent', 'Joining soonest'],
    ['salary', 'for-you', 'Highest salary'],
    ['recommended', 'recent', 'Newest first'],
    ['nonsense', 'nonsense', 'Recommended'],
  ])('labels sort %s on tab %s as the website does (%s)', async (sort, mode, label) => {
    const { jobs } = setup()
    const result = await body<{ sortLabel: string; mode: string }>(await jobs.list(USER, request(`?sort=${sort}&mode=${mode}`)))
    expect(result.sortLabel).toBe(label)
    expect(['for-you', 'sea', 'shore', 'urgent', 'recent']).toContain(result.mode)
  })

  it.each([
    ['a v1 cursor (another list)', () => encodeJobsCursor({ v: 1, after: '00000000-0000-4000-8000-000000000001' }), 'The filters changed. Pull to refresh.'],
    ['a broken cursor', () => 'not-a-token', 'This page of jobs has expired. Pull to refresh.'],
    ['a page past the website’s last', () => Buffer.from(JSON.stringify({ v: 2, page: 51, f: 'abcdefghijklmnop' })).toString('base64url'), 'This page of jobs has expired. Pull to refresh.'],
    ['a cursor with extra fields', () => Buffer.from(JSON.stringify({ v: 2, page: 2, f: 'abcdefghijklmnop', after: 'x' })).toString('base64url'), 'This page of jobs has expired. Pull to refresh.'],
  ])('refuses %s with the website’s words', async (_label, cursor, message) => {
    const { jobs, discover } = setup()
    const response = await jobs.list(USER, request(`?mode=for-you&cursor=${encodeURIComponent(cursor())}`))
    expect(response.status).toBe(400)
    expect(await body(response)).toEqual({ error: { code: 'invalid_request', message } })
    expect(discover).not.toHaveBeenCalled()
  })

  it.each([
    [`?mode=sea&q=${'a'.repeat(121)}`, 'Shorten your search and try again.'],
    [`?region=${'a'.repeat(121)}`, 'Clear the filters and try again.'],
    [`?mode=sea&certificate=${'a'.repeat(101)}`, 'Clear the filters and try again.'],
    [`?mode=sea&department=${'a'.repeat(101)}`, 'Clear the filters and try again.'],
    [`?mode=sea&rank=chief_officer,${'a'.repeat(101)}`, 'Clear the filters and try again.'],
  ])('refuses an over-long value before reading anything (%#)', async (query, message) => {
    const { jobs, discover } = setup()
    const response = await jobs.list(USER, request(query))
    expect(response.status).toBe(400)
    expect(await body(response)).toEqual({ error: { code: 'invalid_request', message } })
    expect(discover).not.toHaveBeenCalled()
  })

  it('accepts a region of 120 characters (the website’s box)', async () => {
    const { jobs } = setup()
    expect((await jobs.list(USER, request(`?region=${'a'.repeat(120)}`))).status).toBe(200)
  })
})

describe('GET /api/mobile/v1/jobs/:id extras (parity A1, A3)', () => {
  const ID = '00000000-0000-4000-8000-000000000001'
  const detailRequest = (query = '') => new Request(`https://internal:3000/api/mobile/v1/jobs/${ID}${query}`)

  it('adds up to 4 similar live jobs, without a match, as the website’s job page', async () => {
    const similar = [job(11), job(12), job(13), job(14), job(15)]
    const { jobs, repository } = setup({ similar, profile: SEAFARER })
    const result = await body<{ job: { similarJobs: Array<Record<string, unknown>> } }>(await jobs.byId(USER, ID, detailRequest()))
    expect(repository.listSimilarJobs).toHaveBeenCalledWith(expect.objectContaining({ id: ID }), 4)
    expect(result.job.similarJobs).toEqual(similar.slice(0, 4).map((item) => toMobileJobSummary(item, ORIGIN)))
    expect(result.job.similarJobs.every((item) => item.match === null)).toBe(true)
    expect(allKeys(result.job.similarJobs).filter((key) => FORBIDDEN.test(key))).toEqual([])
  })

  it('shows the job with no similar jobs when they cannot be read', async () => {
    const { jobs, repository } = setup()
    repository.listSimilarJobs.mockRejectedValue(new Error('database down'))
    const response = await jobs.byId(USER, ID, detailRequest())
    expect(response.status).toBe(200)
    expect((await body<{ job: { similarJobs: unknown[] } }>(response)).job.similarJobs).toEqual([])
  })

  it('opens a closed job only with includeClosed=1, saying why it is closed', async () => {
    const { jobs } = setup({ detail: job(1, { applyUntil: '2026-12-14' }) })
    expect((await jobs.byId(USER, ID, detailRequest())).status).toBe(404)
    expect((await jobs.byId(USER, ID, detailRequest('?includeClosed=true'))).status).toBe(404)
    const response = await jobs.byId(USER, ID, detailRequest('?includeClosed=1'))
    expect(response.status).toBe(200)
    expect((await body<{ job: { closedReason: string } }>(response)).job.closedReason).toBe('apply_by_passed')
  })

  it('says an open job is open with includeClosed=1, and keeps a missing job 404', async () => {
    const open = setup()
    expect((await body<{ job: { closedReason: unknown } }>(await open.jobs.byId(USER, ID, detailRequest('?includeClosed=1')))).job.closedReason).toBeNull()
    const missing = setup({ detail: null })
    expect((await missing.jobs.byId(USER, ID, detailRequest('?includeClosed=1'))).status).toBe(404)
  })
})

describe('POST /api/mobile/v1/jobs/:id/not-interested (parity A2)', () => {
  const ID = '00000000-0000-4000-8000-000000000001'
  const post = (payload: unknown, raw?: string) => new Request(`https://internal:3000/api/mobile/v1/jobs/${ID}/not-interested`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ?? JSON.stringify(payload),
  })

  it('hides the job for the member (kind job) and counts it, as the website’s action', async () => {
    const { jobs, dismissJob, countNotInterested, undoDismissJob } = setup()
    const response = await jobs.notInterested(USER, ID, post({ dismissed: true }))
    expect(response.status).toBe(200)
    expect(await body(response)).toEqual({ jobId: ID, dismissed: true })
    expect(dismissJob).toHaveBeenCalledWith(USER.id, ID)
    expect(countNotInterested).toHaveBeenCalledTimes(1)
    expect(undoDismissJob).not.toHaveBeenCalled()
  })

  it('undoes it without counting', async () => {
    const { jobs, undoDismissJob, countNotInterested } = setup()
    expect(await body(await jobs.notInterested(USER, ID, post({ dismissed: false })))).toEqual({ jobId: ID, dismissed: false })
    expect(undoDismissJob).toHaveBeenCalledWith(USER.id, ID)
    expect(countNotInterested).not.toHaveBeenCalled()
  })

  it.each([
    ['a bad id', 'not-a-uuid', { dismissed: true }],
    ['a missing flag', ID, {}],
    ['a text flag', ID, { dismissed: 'yes' }],
    ['an extra field', ID, { dismissed: true, reason: 'free text' }],
  ])('refuses %s with "Invalid suggestion." (400), never 401', async (_label, id, payload) => {
    const { jobs, dismissJob, undoDismissJob } = setup()
    const response = await jobs.notInterested(USER, id, post(payload))
    expect(response.status).toBe(400)
    expect(await body(response)).toEqual({ error: { code: 'invalid_request', message: 'Invalid suggestion.' } })
    expect(dismissJob).not.toHaveBeenCalled()
    expect(undoDismissJob).not.toHaveBeenCalled()
  })

  it('answers the website’s words when saving fails (500), without counting', async () => {
    const { jobs, dismissJob, undoDismissJob, countNotInterested } = setup()
    dismissJob.mockRejectedValue(new Error('down'))
    undoDismissJob.mockRejectedValue(new Error('down'))
    const hide = await jobs.notInterested(USER, ID, post({ dismissed: true }))
    expect(hide.status).toBe(500)
    expect(await body(hide)).toEqual({ error: { code: 'server_error', message: 'We could not hide this suggestion. Please try again.' } })
    const undo = await jobs.notInterested(USER, ID, post({ dismissed: false }))
    expect(await body(undo)).toEqual({ error: { code: 'server_error', message: 'We could not undo that. Please try again.' } })
    expect(countNotInterested).not.toHaveBeenCalled()
  })
})

describe('GET /api/mobile/v1/jobs/filters additions (parity A1)', () => {
  it('adds the website’s departments, certificates, sorts, joining windows and tabs', async () => {
    const { jobs } = setup()
    const result = await body<Record<string, unknown> & { departments: Array<{ value: string; label: string; domain: string }> }>(await jobs.filters())
    expect(result.departments).toContainEqual({ value: 'deck_officers', label: 'Deck officers', domain: 'sea' })
    expect(result.departments.every((department) => department.domain === 'sea' || department.domain === 'shore')).toBe(true)
    expect(result.certificates).toContain('GMDSS')
    expect(result.sortOptions).toEqual([
      { value: 'recommended', label: 'Recommended' },
      { value: 'best', label: 'Best match' },
      { value: 'recent', label: 'Newest first' },
      { value: 'joining', label: 'Joining soonest' },
      { value: 'salary', label: 'Highest salary' },
    ])
    expect(result.joiningWindows).toEqual([7, 14, 30, 60])
    expect(result.modes).toEqual([
      { value: 'for-you', label: 'For You' },
      { value: 'sea', label: 'Sea Jobs' },
      { value: 'shore', label: 'Shore Jobs' },
      { value: 'urgent', label: 'Urgent Joining' },
      { value: 'recent', label: 'Recently Posted' },
    ])
  })
})
