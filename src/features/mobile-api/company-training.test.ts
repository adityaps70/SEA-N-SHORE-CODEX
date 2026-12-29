import { describe, expect, it, vi } from 'vitest'
import { CrewError, consentWording, stopSharingWording } from '@/features/learning/company-training/crew-rules'
import { StaffCourseError } from '@/features/learning/company-training/staff-courses-repository'
import { createMobileCompanyTraining, type MobileCompanyTrainingDependencies } from './company-training'

const viewer = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.com' }
const INVITE = '11111111-1111-4111-8111-111111111111'
const COMPANY = '22222222-2222-4222-8222-222222222222'
const invitation = { id: INVITE, companyId: COMPANY, companyName: 'Placeholder Shipping', companySlug: 'placeholder-shipping', companyLogoPath: 'orgs/logo.png', inviterName: 'A. B.', expiresAt: '2027-01-10T00:00:00.000Z' }

function setup(overrides: Partial<MobileCompanyTrainingDependencies> = {}) {
  const deps: MobileCompanyTrainingDependencies = {
    invitationsForMember: vi.fn(async () => [invitation]),
    sharingForMember: vi.fn(async () => [{ companyId: COMPANY, companyName: 'Placeholder Shipping', companySlug: 'placeholder-shipping', status: 'active' as const, consentedAt: '2026-12-01T00:00:00.000Z', withdrawnAt: null, courses: 2 }]),
    invitationForMember: vi.fn(async () => ({ invitation, status: 'pending' as const, open: true })),
    accept: vi.fn(async () => invitation),
    decline: vi.fn(async () => invitation),
    withdraw: vi.fn(async () => true),
    staffTrainingForMember: vi.fn(async () => []),
    acceptNewConsent: vi.fn(async () => ({ changed: true })),
    startStaffCourse: vi.fn(async () => ({ slug: 'placeholder-staff-course', alreadyEnrolled: false })),
    sign: vi.fn(async (path: string) => `https://media.example/${path}?signed`),
    ...overrides,
  }
  return { training: createMobileCompanyTraining(deps), deps }
}

describe('mobile Learn: company crew training (member side)', () => {
  it('lists the member’s invitations with a signed logo, and the companies they share with', async () => {
    const { training, deps } = setup()
    const body = await (await training.overview(viewer)).json()
    expect(body.invitations).toEqual([{ ...Object.fromEntries(Object.entries(invitation).filter(([key]) => key !== 'companyLogoPath')), companyLogoUrl: 'https://media.example/orgs/logo.png?signed' }])
    expect(body.sharing).toHaveLength(1)
    expect(deps.invitationsForMember).toHaveBeenCalledWith(viewer.id)
    expect(deps.sharingForMember).toHaveBeenCalledWith(viewer.id)
  })

  it('shows one invitation with what accepting shares, in the website’s words', async () => {
    const { training, deps } = setup()
    const body = await (await training.invitation(viewer, INVITE)).json()
    expect(body.status).toBe('pending')
    expect(body.open).toBe(true)
    expect(body.consent).toEqual(consentWording('Placeholder Shipping'))
    expect(deps.invitationForMember).toHaveBeenCalledWith(viewer.id, INVITE)
    const other = await setup({ invitationForMember: vi.fn(async () => { throw new CrewError('invitation_other_email') }) }).training.invitation(viewer, INVITE)
    expect(other.status).toBe(403)
    const gone = await setup({ invitationForMember: vi.fn(async () => { throw new CrewError('invitation_not_found') }) }).training.invitation(viewer, INVITE)
    expect(gone.status).toBe(404)
    expect((await training.invitation(viewer, 'nope')).status).toBe(404)
  })

  it('accepts and declines with the website’s messages', async () => {
    const { training, deps } = setup()
    expect(await (await training.accept(viewer, INVITE)).json()).toEqual({ message: "You joined Placeholder Shipping's crew training. Courses it assigns you appear in My Learning." })
    expect(deps.accept).toHaveBeenCalledWith(viewer.id, INVITE)
    expect(await (await training.decline(viewer, INVITE)).json()).toEqual({ message: 'Declined. Placeholder Shipping has not been given anything.' })
    expect(deps.decline).toHaveBeenCalledWith(viewer.id, INVITE)
  })

  it('refuses a closed invitation (409) and says sorry for a failure (500), never echoing input', async () => {
    const closed = await setup({ accept: vi.fn(async () => { throw new CrewError('invitation_closed') }) }).training.accept(viewer, INVITE)
    expect(closed.status).toBe(409)
    const failed = await setup({ decline: vi.fn(async () => { throw new Error('db') }) }).training.decline(viewer, INVITE)
    expect(failed.status).toBe(500)
    expect((await failed.json()).error.message).toBe('We could not decline this invitation. Please try again.')
  })

  it('stops sharing with a company', async () => {
    const { training, deps } = setup()
    expect(await (await training.stopSharing(viewer, COMPANY)).json()).toEqual({ message: 'You stopped sharing. The company now sees "Not sharing" instead of your progress. You can still open its courses unless it removes you from its staff list.' })
    expect(deps.withdraw).toHaveBeenCalledWith(viewer.id, COMPANY)
    const missing = await setup({ withdraw: vi.fn(async () => { throw new CrewError('crew_member_not_found') }) }).training.stopSharing(viewer, COMPANY)
    expect(missing.status).toBe(404)
  })

  it('adds the stop-sharing wording to each company and the member’s staff courses (private training)', async () => {
    const staff = { companyId: COMPANY, companyName: 'Placeholder Shipping', companySlug: 'placeholder-shipping', sharing: 'active' as const, open: true, needsNewConsent: true, canAcceptNewConsent: true, courses: [] }
    const { training, deps } = setup({ staffTrainingForMember: vi.fn(async () => [staff]) })
    const body = await (await training.overview(viewer)).json()
    expect(body.sharing[0].stopSharingWording).toBe(stopSharingWording('Placeholder Shipping'))
    expect(body.staffTraining).toEqual([{ ...staff, consent: consentWording('Placeholder Shipping') }])
    expect(deps.staffTrainingForMember).toHaveBeenCalledWith(viewer.id)
  })

  it('accepts the updated sharing terms for the bearer member only', async () => {
    const { training, deps } = setup()
    const response = await training.acceptTerms(viewer, COMPANY)
    expect(response.status).toBe(200)
    expect(deps.acceptNewConsent).toHaveBeenCalledWith(viewer.id, COMPANY)
    expect((await training.acceptTerms(viewer, 'nope')).status).toBe(404)
    const refused = setup({ acceptNewConsent: vi.fn(async () => { throw new StaffCourseError('staff_member_not_found') }) })
    expect((await refused.training.acceptTerms(viewer, COMPANY)).status).toBe(404)
  })

  it('starts a staff-only course and explains a refusal', async () => {
    const { training, deps } = setup()
    expect(await (await training.startStaffCourse(viewer, INVITE)).json()).toEqual({ message: 'Course added to My Learning.', slug: 'placeholder-staff-course' })
    expect(deps.startStaffCourse).toHaveBeenCalledWith(viewer.id, INVITE)
    const needsConsent = setup({ startStaffCourse: vi.fn(async () => { throw new StaffCourseError('staff_consent_needed') }) })
    const refused = await needsConsent.training.startStaffCourse(viewer, INVITE)
    expect(refused.status).toBe(409)
    const notFound = setup({ startStaffCourse: vi.fn(async () => { throw new StaffCourseError('staff_course_not_found') }) })
    expect((await notFound.training.startStaffCourse(viewer, INVITE)).status).toBe(404)
  })

  it('live classes: a course entry carries its class (additive), and Start on a class course says a manager adds them', async () => {
    const course = {
      courseId: INVITE, slug: 'placeholder-live', title: 'Placeholder Live Course', state: 'in_progress' as const, batchMode: 'batches' as const,
      batch: { title: 'Placeholder January class', startsAt: '2027-01-11T04:30:00.000Z', endsAt: null, timeZone: 'Asia/Kolkata' },
    }
    const staff = { companyId: COMPANY, companyName: 'Placeholder Shipping', companySlug: 'placeholder-shipping', sharing: 'active' as const, open: true, needsNewConsent: false, canAcceptNewConsent: false, courses: [course] }
    const { training } = setup({ staffTrainingForMember: vi.fn(async () => [staff]) })
    const body = await (await training.overview(viewer)).json()
    expect(body.staffTraining[0].courses).toEqual([course])
    const classOnly = setup({ startStaffCourse: vi.fn(async () => { throw new StaffCourseError('staff_course_class_only') }) })
    const refused = await classOnly.training.startStaffCourse(viewer, INVITE)
    expect(refused.status).toBe(409)
    expect((await refused.json()).error).toMatchObject({ message: 'Your training manager will add you to a class.' })
  })
})
