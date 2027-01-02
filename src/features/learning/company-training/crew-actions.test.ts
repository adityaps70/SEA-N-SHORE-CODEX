import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Accepting a crew training invitation sends and records the consent version the page showed. Placeholder ids only. */
const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(async () => ({ id: '00000000-0000-4000-8000-0000000000a1' })),
  accept: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/lib/db/client', () => ({ query: vi.fn(), withTransaction: vi.fn() }))
vi.mock('./training-repository', () => ({ trainingRepository: { companySlug: vi.fn(async () => 'placeholder-shipping') } }))
vi.mock('./crew-repository', () => ({ crewRepository: { accept: mocks.accept } }))

import { acceptCompanyInvitationAction } from './crew-actions'
import { CrewError } from './crew-rules'

const ID = '11111111-1111-4111-8111-111111111111'
const invitation = { id: ID, companyId: '22222222-2222-4222-8222-222222222222', companyName: 'Placeholder Shipping' }

describe('acceptCompanyInvitationAction: consent version', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.accept.mockResolvedValue(invitation)
  })

  it('records exactly the version the page showed (v1 while private training is off)', async () => {
    expect(await acceptCompanyInvitationAction(ID, 'company-training-v1')).toMatchObject({ ok: true })
    expect(mocks.accept).toHaveBeenCalledWith('00000000-0000-4000-8000-0000000000a1', ID, 'company-training-v1')
    expect(await acceptCompanyInvitationAction(ID, 'company-training-v2')).toMatchObject({ ok: true })
    expect(mocks.accept).toHaveBeenLastCalledWith('00000000-0000-4000-8000-0000000000a1', ID, 'company-training-v2')
  })

  it('asks the member to read the terms again when they changed, and saves nothing for an unknown version', async () => {
    mocks.accept.mockRejectedValueOnce(new CrewError('consent_changed'))
    expect(await acceptCompanyInvitationAction(ID, 'company-training-v1')).toEqual({
      ok: false,
      error: 'The sharing terms for this invitation changed while you were reading them. Please read the updated terms and accept again.',
    })
    mocks.accept.mockClear()
    expect(await acceptCompanyInvitationAction(ID, 'company-training-v9')).toMatchObject({ ok: false })
    expect(mocks.accept).not.toHaveBeenCalled()
  })
})
