import { describe, expect, it, vi } from 'vitest'
import type { JobsRepository } from '@/features/jobs/repository'
import type { JobListing } from '@/features/jobs/types'
import { createMobileJobs, decodeJobsCursor, encodeJobsCursor, toMobileJobDetail } from './jobs'

const ORIGIN = 'https://seanshore.example'
const NOW = new Date('2026-12-15T09:00:00.000Z')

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
    departmentKey: 'deck',
    acceptedRoleKeys: ['chief_officer'],
    roleOtherText: null,
    minMatchToApply: 70,
    vesselTypes: ['Bulk carrier'],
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

function setup(options: { rows?: JobListing[]; detail?: JobListing | null } = {}) {
  const repository = {
    searchJobs: vi.fn<JobsRepository['searchJobs']>(async () => options.rows ?? [job(1)]),
    getPublishedJob: vi.fn<JobsRepository['getPublishedJob']>(async () => (options.detail === undefined ? job(1) : options.detail)),
  }
  return { jobs: createMobileJobs({ repository, siteOrigin: () => ORIGIN, now: () => NOW }), repository }
}

const request = (query = '') => new Request(`https://internal:3000/api/mobile/v1/jobs${query}`)
async function body<T>(response: Response) { return response.json() as Promise<T> }

const SUMMARY_KEYS = ['applyBy', 'domain', 'employmentType', 'id', 'location', 'organization', 'postedAt', 'rank', 'salary', 'title', 'url', 'urgent'].sort()
const DETAIL_KEYS = [...SUMMARY_KEYS, 'applyUrl', 'certificates', 'department', 'description', 'experienceMaxYears', 'experienceMinYears', 'joiningFrom', 'joiningUntil', 'recruiterVerified', 'regions', 'requirements', 'summary', 'vesselTypes', 'visas'].sort()
/** Never sent to the app: recruiter-only, member ids, addresses, match and anything about plans. */
const FORBIDDEN = /applicant|minMatch|match|companyId|createdBy|recruiterProfileId|address|email|phone|plan|pro\b|upgrade|price|logoPath|storage|acceptedRoleKeys|easyApply/i

function allKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(allKeys)
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => [key, ...allKeys(item)])
  return []
}

describe('GET /api/mobile/v1/jobs', () => {
  it('lists open jobs newest first with the website’s own query (published, visible, still taking applications)', async () => {
    const { jobs, repository } = setup()
    const response = await jobs.list(request())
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
    const result = await body<{ jobs: Record<string, unknown>[] }>(await jobs.list(request()))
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
    })
    expect(JSON.stringify(result)).not.toContain('companies/c1/logo')
    expect(JSON.stringify(result)).not.toContain('internal:3000')
  })

  it('leaves out an unverified organization’s logo (the app cannot use the signed-in logo route)', async () => {
    const { jobs } = setup({ rows: [job(1, { companyVerified: false }), job(2, { companyId: null, companySlug: null, companyLogoPath: null })] })
    const result = await body<{ jobs: Array<{ organization: Record<string, unknown> }> }>(await jobs.list(request()))
    expect(result.jobs[0]!.organization).toEqual({ name: 'Placeholder Shipping', slug: 'placeholder-shipping', logoUrl: null, verified: false })
    expect(result.jobs[1]!.organization).toMatchObject({ slug: null, logoUrl: null })
  })

  it('pages with an opaque cursor holding the last job shown', async () => {
    const rows = Array.from({ length: 21 }, (_, index) => job(index + 1))
    const { jobs, repository } = setup({ rows })
    const first = await body<{ jobs: Array<{ id: string }>; nextCursor: string }>(await jobs.list(request()))
    expect(first.jobs).toHaveLength(20)
    expect(decodeJobsCursor(first.nextCursor)).toEqual({ v: 1, after: rows[19]!.id })

    repository.searchJobs.mockResolvedValueOnce([job(30)])
    const second = await body<{ jobs: Array<{ id: string }>; nextCursor: string | null }>(await jobs.list(request(`?cursor=${first.nextCursor}`)))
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
    const response = await jobs.list(request(`?cursor=${encodeURIComponent(cursor)}`))
    expect(response.status).toBe(400)
    expect((await body<{ error: { code: string } }>(response)).error.code).toBe('invalid_request')
    expect(repository.searchJobs).not.toHaveBeenCalled()
  })

  it('searches with the website’s search words, and refuses an over-long search', async () => {
    const { jobs, repository } = setup()
    await jobs.list(request('?q=%20chief%20officer%20'))
    expect(repository.searchJobs.mock.calls[0]?.[0]).toMatchObject({ query: 'chief officer', sort: 'recent' })
    const long = await jobs.list(request(`?q=${'a'.repeat(121)}`))
    expect(long.status).toBe(400)
    expect(repository.searchJobs).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/mobile/v1/jobs/:id', () => {
  it('shows an open job with plain-text description and the website page to apply on', async () => {
    const { jobs, repository } = setup()
    const response = await jobs.byId('00000000-0000-4000-8000-000000000001')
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
    const response = await jobs.byId('00000000-0000-4000-8000-000000000001')
    expect(response.status).toBe(404)
    expect(await body(response)).toEqual({ error: { code: 'not_found', message: 'This job isn’t available any more.' } })
  })

  it('does not reach the database for an id that is not a job id', async () => {
    const { jobs, repository } = setup()
    expect((await jobs.byId('../admin')).status).toBe(404)
    expect((await jobs.byId('')).status).toBe(404)
    expect(repository.getPublishedJob).not.toHaveBeenCalled()
  })

  it('stays open on its last apply-by day', async () => {
    const { jobs } = setup({ detail: job(1, { applyUntil: '2026-12-15' }) })
    expect((await jobs.byId('00000000-0000-4000-8000-000000000001')).status).toBe(200)
    expect(toMobileJobDetail(job(1, { domain: 'shore' }), ORIGIN).employmentType).toBe('full_time')
  })
})
