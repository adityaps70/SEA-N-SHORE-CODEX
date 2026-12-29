import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  adminActionMfaMissing: vi.fn(),
  switchOn: vi.fn(),
  update: vi.fn(),
  switchOff: vi.fn(),
  grantOrganizationProUntil: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('./mfa-gate', () => ({ ADMIN_MFA_REQUIRED_MESSAGE: 'Set up two-step sign-in first.', adminActionMfaMissing: mocks.adminActionMfaMissing }))
vi.mock('./membership-repository', () => ({ adminMembershipRepository: { grantOrganizationProUntil: mocks.grantOrganizationProUntil } }))
vi.mock('@/features/learning/company-training/private-training-admin-repository', async () => {
  const actual = await vi.importActual<typeof import('@/features/learning/company-training/private-training-admin-repository')>('@/features/learning/company-training/private-training-admin-repository')
  return {
    PrivateTrainingAdminError: actual.PrivateTrainingAdminError,
    privateTrainingAdminRepository: { switchOn: mocks.switchOn, update: mocks.update, switchOff: mocks.switchOff },
  }
})
vi.mock('@/lib/db/client', () => ({ query: vi.fn(), withTransaction: vi.fn() }))

import { giveOrganizationProUntil, savePrivateTraining, switchOffPrivateTraining } from './private-training-admin-actions'
import { PrivateTrainingAdminError } from '@/features/learning/company-training/private-training-admin-repository'
import { indiaToday } from '@/features/learning/company-training/private-training-admin-rules'

/** Admin › Organizations › Private training and "Give Organization Pro until <date>": validation and refusals. */
const companyId = '44444444-4444-4444-8444-444444444444'
const later = indiaToday(new Date(Date.now() + 40 * 86_400_000))
const form = { staffLimit: '120', videoHoursLimit: '30', activeCourseLimit: '40', dailyInviteLimit: '300', endsOn: later }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: 'admin-1' })
  mocks.adminActionMfaMissing.mockResolvedValue(false)
  mocks.switchOn.mockResolvedValue({ changed: true })
  mocks.update.mockResolvedValue({ changed: true })
  mocks.switchOff.mockResolvedValue({ changed: true })
})

describe('savePrivateTraining', () => {
  it('refuses a switch-on without the staff limit, video hours and end date, before touching anything', async () => {
    const result = await savePrivateTraining(companyId, 'switch_on', { ...form, staffLimit: '', videoHoursLimit: '', endsOn: '' })
    expect(result).toEqual({
      ok: false,
      error: 'Check the highlighted fields.',
      fieldErrors: { staffLimit: 'Enter the staff limit.', videoHoursLimit: 'Enter the video hours limit.', endsOn: 'Enter the end date.' },
    })
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
    expect(mocks.switchOn).not.toHaveBeenCalled()
  })

  it('refuses a daily invitation limit over 500', async () => {
    const result = await savePrivateTraining(companyId, 'update', { ...form, dailyInviteLimit: '600' })
    expect(result).toMatchObject({ ok: false, fieldErrors: { dailyInviteLimit: 'The daily invitation limit must be between 1 and 500.' } })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('switches on with the numbers entered, after the admin second-factor check', async () => {
    await expect(savePrivateTraining(companyId, 'switch_on', form)).resolves.toEqual({ ok: true, message: 'Private training is on for this organization.' })
    expect(mocks.adminActionMfaMissing).toHaveBeenCalledWith('admin-1')
    expect(mocks.switchOn).toHaveBeenCalledWith('admin-1', companyId, { staffLimit: 120, videoHoursLimit: 30, activeCourseLimit: 40, dailyInviteLimit: 300, endsOn: later })
  })

  it('needs the admin second factor', async () => {
    mocks.adminActionMfaMissing.mockResolvedValue(true)
    await expect(savePrivateTraining(companyId, 'switch_on', form)).resolves.toEqual({ ok: false, error: 'Set up two-step sign-in first.' })
    expect(mocks.switchOn).not.toHaveBeenCalled()
  })

  it('turns repository refusals into plain messages', async () => {
    mocks.switchOn.mockRejectedValue(new PrivateTrainingAdminError('admin_forbidden'))
    await expect(savePrivateTraining(companyId, 'switch_on', form)).resolves.toEqual({ ok: false, error: 'Only Sea N Shore administrators can change private training.' })
    mocks.switchOff.mockRejectedValue(new PrivateTrainingAdminError('private_training_not_on'))
    await expect(switchOffPrivateTraining(companyId)).resolves.toEqual({ ok: false, error: 'Private training is not on for this organization. Reload the page.' })
  })
})

describe('giveOrganizationProUntil', () => {
  it('warns and changes nothing when the organization already pays', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({ changed: false, reason: 'paid_plan' })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement' })).resolves.toEqual({
      ok: false,
      warning: true,
      error: 'This organization already pays for a plan. Nothing was changed.',
    })
  })

  it('needs a future date and a reason', async () => {
    await expect(giveOrganizationProUntil({ companyId, until: indiaToday(), reason: 'Placeholder pilot agreement' })).resolves.toEqual({ ok: false, error: 'The end date must be after today.' })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: '  ' })).resolves.toEqual({ ok: false, error: 'Add a clear reason for giving Organization Pro.' })
    expect(mocks.grantOrganizationProUntil).not.toHaveBeenCalled()
  })

  it('gives Organization Pro until the date', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({ changed: true, until: later, expiresAt: 'x', granted: [], kept: [] })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement' })).resolves.toMatchObject({ ok: true })
    expect(mocks.grantOrganizationProUntil).toHaveBeenCalledWith('admin-1', { companyId, until: later, reason: 'Placeholder pilot agreement' })
  })
})

describe('Give Organization Pro never reaches payment code', () => {
  it('imports nothing from billing, payments or the payment provider, and writes only grants and the audit', async () => {
    const { readFileSync } = await import('node:fs')
    for (const file of ['src/features/admin/private-training-admin-actions.ts', 'src/features/admin/membership-repository.ts']) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).not.toMatch(/from '@\/features\/(billing|payments)|cashfree/i)
    }
    const repository = readFileSync('src/features/admin/membership-repository.ts', 'utf8')
    const body = repository.slice(repository.indexOf('async function grantOrganizationProUntil'), repository.indexOf('async function revokeEntitlement'))
    expect(body).not.toMatch(/insert into public\.(account_subscriptions|subscription_checkouts|subscription_payments|plan_trials)/)
    expect(body).not.toMatch(/update public\.(account_subscriptions|subscription_checkouts|subscription_payments|plan_trials)/)
  })
})
