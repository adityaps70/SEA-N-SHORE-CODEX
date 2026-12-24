import { describe, expect, it, vi } from 'vitest'
import type { CreatorVerificationState } from '@/features/verifications/application'
import { createMobileVerifications, type MobileVerificationsDependencies } from './verifications'

const viewer = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.com' }
const state = (overrides: Partial<CreatorVerificationState>): CreatorVerificationState => ({
  id: 'v1', type: 'recruiter', status: 'pending', source: 'self_service' as CreatorVerificationState['source'], application: null,
  submittedAt: '2026-12-01T00:00:00.000Z', reviewedAt: null, reviewNote: null, ...overrides,
})

function setup(overrides: Partial<MobileVerificationsDependencies> = {}) {
  const deps: MobileVerificationsDependencies = {
    creatorState: vi.fn(async (_profileId: string, type: string) => (type === 'recruiter'
      ? state({ status: 'rejected', reviewNote: 'Add your crewing licence.', reviewedAt: '2026-12-03T00:00:00.000Z' })
      : null)),
    trainerState: vi.fn(async () => ({
      kind: 'mentor' as const, applicationId: 'a1', status: 'approved' as const, submittedAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z',
      adminReviewNote: null, mentorId: 'm1', mentorStatus: 'active' as const,
    })),
    webUrl: (path: string) => `https://seanshore.example${path}`,
    ...overrides,
  }
  return { verifications: createMobileVerifications(deps), deps }
}

describe('mobile Settings › Verifications (read-only)', () => {
  it('shows each verification’s status in the website’s words, with the review note and where to apply', async () => {
    const { verifications, deps } = setup()
    const { verifications: list } = await (await verifications.list(viewer)).json()
    expect(list.map((item: { type: string; status: string; statusLabel: string; canApply: boolean }) => [item.type, item.status, item.statusLabel, item.canApply])).toEqual([
      ['recruiter', 'action_required', 'Action required', true],
      ['event_host', 'not_applied', 'Not applied', true],
      ['trainer', 'verified', 'Verified', false],
    ])
    expect(list[0]).toMatchObject({ reviewNote: 'Add your crewing licence.', reviewedAt: '2026-12-03T00:00:00.000Z', webUrl: 'https://seanshore.example/settings/verifications/recruiter' })
    expect(list[1].webUrl).toBe('https://seanshore.example/settings/verifications/event-host')
    expect(list[2].webUrl).toBe('https://seanshore.example/learn/teach')
    expect(deps.creatorState).toHaveBeenCalledWith(viewer.id, 'recruiter')
    expect(deps.creatorState).toHaveBeenCalledWith(viewer.id, 'event_host')
    expect(deps.trainerState).toHaveBeenCalledWith(viewer.id)
  })

  it('covers review, suspension and trainer approval in progress', async () => {
    const { verifications } = setup({
      creatorState: vi.fn(async (_profileId: string, type: string) => state({ type: type as CreatorVerificationState['type'], status: type === 'recruiter' ? 'pending' : 'suspended' })),
      trainerState: vi.fn(async () => ({
        kind: 'application' as const, applicationId: 'a1', status: 'approved' as const, submittedAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z',
        adminReviewNote: 'Looks good.', mentorId: null, mentorStatus: null,
      })),
    })
    const { verifications: list } = await (await verifications.list(viewer)).json()
    expect(list.map((item: { status: string; canApply: boolean }) => [item.status, item.canApply])).toEqual([
      ['under_review', false], ['suspended', false], ['processing', false],
    ])
    expect(list[2].reviewNote).toBe('Looks good.')
  })

  it('says nothing about plans or prices (held for after the trial launch)', async () => {
    const body = JSON.stringify(await (await setup().verifications.list(viewer)).json())
    expect(body).not.toMatch(/Creator Pro|plan|price|₹/i)
  })
})
