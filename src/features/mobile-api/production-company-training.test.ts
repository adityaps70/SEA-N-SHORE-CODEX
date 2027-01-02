import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Batch 8: company crew training works for the member behind the bearer token alone (every cookie read throws here). */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  const invitation = { id: 'i', companyId: 'c', companyName: 'Placeholder Shipping', companySlug: 'placeholder-shipping', companyLogoPath: null, inviterName: null, expiresAt: '2027-01-10T00:00:00.000Z' }
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    verifyMobileRequest: vi.fn(),
    invitationsForMember: vi.fn(async () => []),
    sharingForMember: vi.fn(async () => []),
    invitationForMember: vi.fn(async () => ({ invitation, status: 'pending', open: true })),
    accept: vi.fn(async () => invitation),
    decline: vi.fn(async () => invitation),
    withdraw: vi.fn(async () => true),
    companySlug: vi.fn(async () => 'placeholder-shipping'),
    staffTrainingForMember: vi.fn(async () => []),
    acceptNewConsent: vi.fn(async () => ({ changed: true })),
    startStaffCourse: vi.fn(async () => ({ slug: 'placeholder-staff-course', alreadyEnrolled: false })),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/learning/company-training/crew-repository', () => ({
  crewRepository: {
    invitationsForMember: mocks.invitationsForMember, sharingForMember: mocks.sharingForMember, invitationForMember: mocks.invitationForMember,
    accept: mocks.accept, decline: mocks.decline, withdraw: mocks.withdraw,
  },
}))
vi.mock('@/features/learning/company-training/staff-courses-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/learning/company-training/staff-courses-repository')>()),
  staffCoursesRepository: { staffTrainingForMember: mocks.staffTrainingForMember, acceptNewConsent: mocks.acceptNewConsent, startStaffCourse: mocks.startStaffCourse },
}))
vi.mock('@/features/learning/company-training/training-repository', () => ({ trainingRepository: { companySlug: mocks.companySlug } }))
vi.mock('@/lib/images/media-image-src', () => ({ createMediaImageSrc: vi.fn(async () => 'https://media.example/x') }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const USER = { id: '00000000-0000-4000-8000-0000000000a1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ID = '22222222-2222-4222-8222-222222222222'
type Module = Record<string, (request: Request, params: unknown) => Promise<Response>>
const BASE = '@/app/api/mobile/v1/learn'
const request = (method = 'GET') => new Request('https://seanshore.example/api/mobile/v1/learn/company-training', { method, headers: { authorization: 'Bearer t' } })
const byId = { params: Promise.resolve({ id: ID }) }

describe('production company crew training (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('lists, reads, accepts, declines and stops sharing for the member behind the bearer token', async () => {
    const overview = await import(`${BASE}/company-training/route`) as Module
    expect((await overview.GET!(request(), undefined)).status).toBe(200)
    expect(mocks.invitationsForMember).toHaveBeenCalledWith(USER.id)
    expect(mocks.sharingForMember).toHaveBeenCalledWith(USER.id)
    expect(mocks.staffTrainingForMember).toHaveBeenCalledWith(USER.id)
    const one = await import(`${BASE}/company-invitations/[id]/route`) as Module
    expect((await one.GET!(request(), byId)).status).toBe(200)
    expect(mocks.invitationForMember).toHaveBeenCalledWith(USER.id, ID)
    const accept = await import(`${BASE}/company-invitations/[id]/accept/route`) as Module
    expect((await accept.POST!(request('POST'), byId)).status).toBe(200)
    expect(mocks.accept).toHaveBeenCalledWith(USER.id, ID, null)
    // The version of the terms the app showed goes with the answer and is what the repository records.
    const withVersion = new Request('https://seanshore.example/api/mobile/v1/learn/company-training', {
      method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify({ consentVersion: 'company-training-v1' }),
    })
    expect((await accept.POST!(withVersion, byId)).status).toBe(200)
    expect(mocks.accept).toHaveBeenLastCalledWith(USER.id, ID, 'company-training-v1')
    const decline = await import(`${BASE}/company-invitations/[id]/decline/route`) as Module
    expect((await decline.POST!(request('POST'), byId)).status).toBe(200)
    expect(mocks.decline).toHaveBeenCalledWith(USER.id, ID)
    const stop = await import(`${BASE}/company-training/[companyId]/stop-sharing/route`) as Module
    expect((await stop.POST!(request('POST'), { params: Promise.resolve({ companyId: ID }) })).status).toBe(200)
    expect(mocks.withdraw).toHaveBeenCalledWith(USER.id, ID)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('private training: accepts the new terms and starts a staff course for the member behind the bearer token', async () => {
    const terms = await import(`${BASE}/company-training/[companyId]/accept-terms/route`) as Module
    expect((await terms.POST!(request('POST'), { params: Promise.resolve({ companyId: ID }) })).status).toBe(200)
    expect(mocks.acceptNewConsent).toHaveBeenCalledWith(USER.id, ID)
    const start = await import(`${BASE}/staff-courses/[courseId]/start/route`) as Module
    expect((await start.POST!(request('POST'), { params: Promise.resolve({ courseId: ID }) })).status).toBe(200)
    expect(mocks.startStaffCourse).toHaveBeenCalledWith(USER.id, ID)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
