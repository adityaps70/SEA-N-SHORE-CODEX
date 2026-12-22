import { describe, expect, it, vi } from 'vitest'
import { VESSEL_TYPES } from '@/features/jobs/catalog'
import { jobMatchDisplay } from '@/features/jobs/match-display'
import { memberJobMatch } from '@/features/jobs/member-match'
import type { JobsRepository } from '@/features/jobs/repository'
import type { JobCandidateProfile, JobListing } from '@/features/jobs/types'
import { createMobileJobs, decodeJobsCursor, encodeJobsCursor, jobsFilterFingerprint, toMobileJobDetail } from './jobs'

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

function setup(options: { rows?: JobListing[]; detail?: JobListing | null; profile?: JobCandidateProfile | null; v2?: boolean } = {}) {
  const repository = {
    searchJobs: vi.fn<JobsRepository['searchJobs']>(async () => options.rows ?? [job(1)]),
    getPublishedJob: vi.fn<JobsRepository['getPublishedJob']>(async () => (options.detail === undefined ? job(1) : options.detail)),
    getCandidateProfile: vi.fn<JobsRepository['getCandidateProfile']>(async () => options.profile ?? null),
  }
  const matchingV2 = vi.fn<(profileId: string) => Promise<boolean>>(async () => options.v2 ?? false)
  const ensureRoleCatalog = vi.fn(async () => undefined)
  return {
    jobs: createMobileJobs({ repository, siteOrigin: () => ORIGIN, matchingV2, ensureRoleCatalog, now: () => NOW }),
    repository,
    matchingV2,
    ensureRoleCatalog,
  }
}

const request = (query = '') => new Request(`https://internal:3000/api/mobile/v1/jobs${query}`)
async function body<T>(response: Response) { return response.json() as Promise<T> }

const SUMMARY_KEYS = ['applyBy', 'domain', 'employmentType', 'id', 'location', 'match', 'organization', 'postedAt', 'rank', 'salary', 'title', 'url', 'urgent'].sort()
const DETAIL_KEYS = [...SUMMARY_KEYS, 'applyUrl', 'matchDetail', 'certificates', 'department', 'description', 'experienceMaxYears', 'experienceMinYears', 'joiningFrom', 'joiningUntil', 'recruiterVerified', 'regions', 'requirements', 'summary', 'vesselTypes', 'visas'].sort()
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
    expect(Object.keys(result).sort()).toEqual(['ranks', 'vesselTypes'])
    expect(result.ranks).toContainEqual({ value: 'chief_officer', label: 'Chief Officer', department: 'Deck officers' })
    expect(result.ranks.some((rank) => rank.value.startsWith('other_'))).toBe(false)
    expect(new Set(result.ranks.map((rank) => rank.value)).size).toBe(result.ranks.length)
    expect(result.vesselTypes).toEqual(VESSEL_TYPES.map((vessel) => ({ value: vessel, label: vessel })))
    expect(repository.searchJobs).not.toHaveBeenCalled()
  })
})
