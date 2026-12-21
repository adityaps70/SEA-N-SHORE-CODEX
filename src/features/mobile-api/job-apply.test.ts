import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { ApplyGate } from '@/features/jobs/apply-gate'
import type { JobListing } from '@/features/jobs/types'
import type { OwnProfile } from '@/features/profiles/types'
import { createMobileJobApply, type MobileJobApplyDependencies } from './job-apply'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const jobId = '00000000-0000-4000-8000-0000000000j1'.replace('j', 'a')
const job = { id: jobId, title: 'Second Officer', minMatchToApply: 60 } as unknown as JobListing
const profile = { id: viewer.id, fullName: 'Aditya Singh', headline: 'Second Officer', rank: 'Second Officer', avatarUrl: null } as unknown as OwnProfile
const cv = { storagePath: `job-applications/${viewer.id}/${jobId}/cv.pdf`, fileName: 'cv.pdf', mimeType: 'application/pdf' as const, sizeBytes: 120_000 }

function setup(overrides: Partial<MobileJobApplyDependencies> = {}) {
  const deps: MobileJobApplyDependencies = {
    canApplyAtAll: vi.fn(async () => true),
    isMemberReady: vi.fn(async () => true),
    getPublishedJob: vi.fn(async () => job),
    isAcceptingApplications: vi.fn(async () => true),
    hasApplied: vi.fn(async () => false),
    gate: vi.fn(async (): Promise<ApplyGate> => ({ status: 'open' })),
    ownProfile: vi.fn(async () => profile),
    createCvUpload: vi.fn(async () => ({ ...cv, uploadUrl: 'https://uploads.example/put' })),
    verifyCv: vi.fn(async () => cv),
    removeCv: vi.fn(async () => undefined),
    createApplication: vi.fn(async () => undefined),
    metric: vi.fn(async () => undefined),
    ...overrides,
  }
  return { jobs: createMobileJobApply(deps), deps }
}

const post = (body: unknown) => new Request('https://example.test/api/mobile/v1/jobs/apply', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

describe('mobile job apply: state', () => {
  it('says the member may apply and shows the Maritime Passport that goes with it', async () => {
    const { jobs } = setup()
    expect(await (await jobs.state(viewer, jobId)).json()).toEqual({ application: {
      applied: false, canApply: true, reason: null, gaps: [],
      passport: { fullName: 'Aditya Singh', headline: 'Second Officer', rank: 'Second Officer', avatarUrl: null },
    } })
  })

  it('gives the website’s reason: applied, profile incomplete (with the gaps), below the minimum, closed', async () => {
    const applied = setup({ hasApplied: vi.fn(async () => true) })
    expect((await (await applied.jobs.state(viewer, jobId)).json()).application).toMatchObject({ applied: true, canApply: false, reason: null })

    const incomplete = setup({ gate: vi.fn(async (): Promise<ApplyGate> => ({ status: 'incomplete', message: 'Complete your profile to apply', gaps: [{ key: 'rank', label: 'Rank', href: '/profile' }, { key: 'sea_time', label: 'Sea time', href: '/profile' }] })) })
    expect((await (await incomplete.jobs.state(viewer, jobId)).json()).application).toMatchObject({
      canApply: false, reason: 'Complete your profile to apply: Rank, Sea time.', gaps: ['Rank', 'Sea time'],
    })

    const below = setup({ gate: vi.fn(async (): Promise<ApplyGate> => ({ status: 'below_minimum', message: 'Below this job’s minimum (60%) · you’re at 40%', minimum: 60, score: 40, missing: ['CoC Class II'] })) })
    expect((await (await below.jobs.state(viewer, jobId)).json()).application.reason).toBe('Below this job’s minimum (60%) · you’re at 40%. Missing: CoC Class II.')

    const closed = setup({ isAcceptingApplications: vi.fn(async () => false) })
    expect((await (await closed.jobs.state(viewer, jobId)).json()).application.reason).toBe('This job is no longer accepting applications.')
    const notReady = setup({ isMemberReady: vi.fn(async () => false) })
    expect((await (await notReady.jobs.state(viewer, jobId)).json()).application.reason).toBe('Complete your Sea N Shore profile before applying.')
    expect((await setup({ getPublishedJob: vi.fn(async () => null) }).jobs.state(viewer, jobId)).status).toBe(404)
  })
})

describe('mobile job apply: CV upload', () => {
  it('gives a link for a PDF up to 10 MB to a member who may apply', async () => {
    const { jobs, deps } = setup()
    const response = await jobs.cvUpload(viewer, jobId, post({ fileName: 'cv.pdf', mimeType: 'application/pdf', sizeBytes: 120_000 }))
    expect((await response.json()).upload).toEqual({ ...cv, uploadUrl: 'https://uploads.example/put' })
    expect(deps.createCvUpload).toHaveBeenCalledWith({ profileId: viewer.id, jobId, fileName: 'cv.pdf', mimeType: 'application/pdf', sizeBytes: 120_000 })
    for (const body of [{ fileName: 'cv.docx', mimeType: 'application/msword', sizeBytes: 10 }, { fileName: 'cv.pdf', mimeType: 'application/pdf', sizeBytes: 11 * 1024 * 1024 }]) {
      expect((await (await jobs.cvUpload(viewer, jobId, post(body))).json()).error.message).toBe('Attach a PDF CV up to 10 MB.')
    }
    const refused = setup({ canApplyAtAll: vi.fn(async () => false) })
    expect((await refused.jobs.cvUpload(viewer, jobId, post({ fileName: 'cv.pdf', mimeType: 'application/pdf', sizeBytes: 10 }))).status).toBe(403)
    expect(refused.deps.createCvUpload).not.toHaveBeenCalled()
  })
})

describe('mobile job apply: apply', () => {
  it('applies with the message and a checked CV, once', async () => {
    const { jobs, deps } = setup()
    expect(await (await jobs.apply(viewer, post({ jobId, coverNote: '  Available from March.  ', cv }))).json()).toEqual({ applied: true, alreadyApplied: false })
    expect(deps.verifyCv).toHaveBeenCalledWith({ profileId: viewer.id, jobId, ...cv })
    expect(deps.createApplication).toHaveBeenCalledWith(jobId, viewer.id, cv, 'Available from March.', 'job_page')
    expect(deps.metric).toHaveBeenCalledWith('jobs.applications.job_page')

    const again = setup({ hasApplied: vi.fn(async () => true) })
    expect(await (await again.jobs.apply(viewer, post({ jobId }))).json()).toEqual({ applied: true, alreadyApplied: true })
    expect(again.deps.createApplication).not.toHaveBeenCalled()
  })

  it('applies without a CV or message; a race to the same application counts as applied', async () => {
    const duplicate = Object.assign(new Error('duplicate'), { code: '23505' })
    const { jobs, deps } = setup({ createApplication: vi.fn(async () => { throw duplicate }) })
    expect(await (await jobs.apply(viewer, post({ jobId }))).json()).toEqual({ applied: true, alreadyApplied: true })
    expect(deps.createApplication).toHaveBeenCalledWith(jobId, viewer.id, null, null, 'job_page')
  })

  it('refuses with the website’s words and removes a CV a failed apply left', async () => {
    const gated = setup({ gate: vi.fn(async (): Promise<ApplyGate> => ({ status: 'sea_job_profile_type', message: 'This role is for seafarers. Update your profile type if this is wrong.', href: '/profile' })) })
    const refused = await gated.jobs.apply(viewer, post({ jobId }))
    expect(refused.status).toBe(403)
    expect((await refused.json()).error.message).toBe('This role is for seafarers. Update your profile type if this is wrong.')

    const fake = setup({ verifyCv: vi.fn(async () => { throw new Error('job_application_cv_content_mismatch') }) })
    expect((await (await fake.jobs.apply(viewer, post({ jobId, cv }))).json()).error.message)
      .toBe('This file is not a real PDF. Save your CV as a PDF (File › Save as PDF) and attach it again.')

    const failing = setup({ createApplication: vi.fn(async () => { throw new Error('db down') }) })
    expect((await failing.jobs.apply(viewer, post({ jobId, cv }))).status).toBe(500)
    expect(failing.deps.removeCv).toHaveBeenCalledWith(cv.storagePath)

    const long = await setup().jobs.apply(viewer, post({ jobId, coverNote: 'x'.repeat(2001) }))
    expect((await long.json()).error.message).toBe('Keep your message to the employer under 2,000 characters.')
    expect((await setup().jobs.apply(viewer, post({ jobId, cv: { ...cv, mimeType: 'image/png' } }))).status).toBe(400)
    expect((await setup({ isAcceptingApplications: vi.fn(async () => false) }).jobs.apply(viewer, post({ jobId }))).status).toBe(409)
  })
})
