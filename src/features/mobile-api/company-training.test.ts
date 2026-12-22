import { describe, expect, it, vi } from 'vitest'
import { CrewError, consentWording } from '@/features/learning/company-training/crew-rules'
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
    expect(await (await training.stopSharing(viewer, COMPANY)).json()).toEqual({ message: 'You stopped sharing. Your courses stay yours; the company now sees only that you stopped sharing.' })
    expect(deps.withdraw).toHaveBeenCalledWith(viewer.id, COMPANY)
    const missing = await setup({ withdraw: vi.fn(async () => { throw new CrewError('crew_member_not_found') }) }).training.stopSharing(viewer, COMPANY)
    expect(missing.status).toBe(404)
  })
})
