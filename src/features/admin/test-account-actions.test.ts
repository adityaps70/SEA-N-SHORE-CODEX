import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Test / tutorial accounts (migration 0125): Admin › Users › a member › "Test / tutorial account". The action needs a
 * signed-in platform administrator whose session answered the authenticator app, and a reason; the repository then
 * re-checks the role and writes the audit row (test-accounts integration test). Placeholder data only.
 */
const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  setUserTestAccount: vi.fn(),
  revalidatePath: vi.fn(),
}))

// Round 15: the real admin MFA gate, with the role and the session's MFA status mocked underneath.
const adminMfa = vi.hoisted(() => ({
  isPlatformAdministrator: vi.fn(async (userId: string) => { void userId; return true }),
  getCurrentMfaStatus: vi.fn(async (): Promise<unknown> => ({ kind: 'eligible', enabled: true, email: 'admin@example.com', hostedSession: false })),
}))
vi.mock('@/features/auth/mfa-status', () => ({ getCurrentMfaStatus: adminMfa.getCurrentMfaStatus }))
vi.mock('@/features/account-security/admin-step-up-runtime', () => ({ hasAdminStepUp: vi.fn(async () => false) }))
vi.mock('@/features/country-admins/repository', () => ({ countryAdminRepository: { getCountries: vi.fn(async () => null) } }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/admin/repository', () => ({
  adminRepository: { isPlatformAdministrator: adminMfa.isPlatformAdministrator, setUserTestAccount: mocks.setUserTestAccount },
}))

import { ADMIN_MFA_REQUIRED_MESSAGE } from './mfa-gate'
import { setTestAccountAction } from './test-account-actions'
import { TEST_ACCOUNT_FLAG_MISSING_MESSAGE, TestAccountFlagMissingError } from '@/features/profiles/test-account-flag'

const profileId = '22222222-2222-4222-8222-222222222222'
const idle = { status: 'idle' as const, revision: 0 }

function form(entries: Record<string, string> = {}) {
  const data = new FormData()
  data.set('profileId', profileId)
  data.set('testAccount', 'on')
  data.set('reason', 'Records tutorials')
  for (const [key, value] of Object.entries(entries)) data.set(key, value)
  return data
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: 'admin-1' })
  mocks.setUserTestAccount.mockResolvedValue(true)
})

describe('setTestAccountAction', () => {
  it('marks the account with the trimmed reason and refreshes the admin pages', async () => {
    const result = await setTestAccountAction(idle, form({ reason: '  Records tutorials  ' }))
    expect(result).toEqual({ status: 'saved', message: 'Marked as a test / tutorial account. Other members can no longer find it.', revision: 1 })
    expect(mocks.setUserTestAccount).toHaveBeenCalledWith('admin-1', profileId, true, 'Records tutorials')
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/admin/users/${profileId}`)
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/users')
  })

  it('turns it off again', async () => {
    const result = await setTestAccountAction(idle, form({ testAccount: 'off' }))
    expect(result).toMatchObject({ status: 'saved', message: 'No longer a test / tutorial account. Other members can find it again.' })
    expect(mocks.setUserTestAccount).toHaveBeenCalledWith('admin-1', profileId, false, 'Records tutorials')
  })

  it('says so when the account was already in that state', async () => {
    mocks.setUserTestAccount.mockResolvedValue(false)
    expect(await setTestAccountAction(idle, form())).toMatchObject({ status: 'saved', message: 'This account was already a test / tutorial account.' })
  })

  it('refuses a platform administrator whose session has not answered an authenticator app', async () => {
    adminMfa.getCurrentMfaStatus.mockResolvedValueOnce({ kind: 'eligible', enabled: false, email: 'admin@example.com', hostedSession: false })
    const result = await setTestAccountAction(idle, form())
    expect(result).toEqual({ status: 'error', message: ADMIN_MFA_REQUIRED_MESSAGE, revision: 1 })
    expect(adminMfa.isPlatformAdministrator).toHaveBeenCalledWith('admin-1')
    expect(mocks.setUserTestAccount).not.toHaveBeenCalled()
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })

  it('needs a signed-in member', async () => {
    mocks.requireAwsUser.mockRejectedValue(new Error('unauthenticated'))
    const result = await setTestAccountAction(idle, form())
    expect(result).toMatchObject({ status: 'error', message: 'Your session may have expired. Sign in again.' })
    expect(mocks.setUserTestAccount).not.toHaveBeenCalled()
  })

  it('leaves a member who is not an administrator to the repository, which refuses', async () => {
    adminMfa.isPlatformAdministrator.mockResolvedValueOnce(false)
    mocks.setUserTestAccount.mockRejectedValue(new Error('admin_forbidden'))
    const result = await setTestAccountAction(idle, form())
    expect(result).toMatchObject({ status: 'error', message: 'Only Sea N Shore administrators can mark a test / tutorial account.' })
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })

  it.each([
    ['no reason', { reason: '   ' }],
    ['a reason that is too short', { reason: 'abc' }],
    ['a reason that is too long', { reason: 'x'.repeat(501) }],
    ['no on / off choice', { testAccount: 'maybe' }],
    ['a profile id that is not a uuid', { profileId: 'not-a-uuid' }],
  ])('refuses %s before anything is read', async (_label, entries) => {
    const result = await setTestAccountAction(idle, form(entries))
    expect(result.status).toBe('error')
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
    expect(mocks.setUserTestAccount).not.toHaveBeenCalled()
  })

  it('explains each refusal from the repository and changes nothing else', async () => {
    mocks.setUserTestAccount.mockRejectedValueOnce(new TestAccountFlagMissingError())
    expect(await setTestAccountAction(idle, form())).toMatchObject({ status: 'error', message: TEST_ACCOUNT_FLAG_MISSING_MESSAGE })
    mocks.setUserTestAccount.mockRejectedValueOnce(new Error('admin_user_not_found'))
    expect(await setTestAccountAction(idle, form())).toMatchObject({ status: 'error', message: 'This user could not be found.' })
    mocks.setUserTestAccount.mockRejectedValueOnce(new Error('admin_user_deleted'))
    expect(await setTestAccountAction(idle, form())).toMatchObject({ status: 'error', message: 'This account has already been permanently deleted.' })
    mocks.setUserTestAccount.mockRejectedValueOnce(new Error('connection reset'))
    expect(await setTestAccountAction(idle, form())).toMatchObject({ status: 'error', message: 'The test / tutorial setting could not be saved. Nothing was changed. Please try again.' })
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })
})
