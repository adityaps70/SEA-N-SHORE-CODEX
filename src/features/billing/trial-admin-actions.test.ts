import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { planTrials2027Schema, SITE_SETTING_DEFAULTS, type PlanTrials2027 } from '@/features/site-settings/schemas'

/**
 * Auto-pay free trials (owner, 10 Dec): Admin › Billing › "Free trials from 1 Jan 2027". The real admin check
 * (requirePlatformAdministratorUser) runs with its role lookup and MFA gate mocked, so each action is shown to refuse a
 * member, refuse an administrator without an authenticator app, and save (with who changed it) for one with it.
 */

const ADMIN = '11111111-1111-4111-8111-111111111111'
const MEMBER_ID = '22222222-2222-4222-8222-222222222222'
const COMPANY_ID = '33333333-3333-4333-8333-333333333333'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  isPlatformAdministrator: vi.fn(),
  enforceMfa: vi.fn(),
  update: vi.fn(),
  findAccount: vi.fn(),
  merchantTrialsReady: vi.fn(),
  revalidatePath: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/admin/repository', () => ({ adminRepository: { isPlatformAdministrator: mocks.isPlatformAdministrator } }))
vi.mock('@/features/admin/mfa-gate', () => ({ enforcePlatformAdminMfa: mocks.enforceMfa }))
vi.mock('@/features/site-settings/repository', async (importOriginal) => ({
  ...(await importOriginal() as object),
  siteSettingsRepository: { update: mocks.update },
}))
vi.mock('./trial-admin-repository', () => ({ trialAdminRepository: { findAccount: mocks.findAccount, merchantTrialsReady: mocks.merchantTrialsReady } }))

const { SiteSettingValidationError } = await import('@/features/site-settings/repository')
const { addEarlyAccessAction, removeEarlyAccessAction, setPlanTrialSwitchAction, setTestTrialDaysAction } = await import('./trial-admin-actions')

/** The saved setting, changed the way the real repository does: change(current), then the schema. */
let stored: PlanTrials2027

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-13T06:00:00.000Z'))
  stored = { ...SITE_SETTING_DEFAULTS.plan_trials_2027 }
  mocks.requireAwsUser.mockResolvedValue({ id: ADMIN })
  mocks.isPlatformAdministrator.mockResolvedValue(true)
  mocks.enforceMfa.mockResolvedValue(undefined)
  mocks.merchantTrialsReady.mockResolvedValue(false)
  mocks.update.mockImplementation(async (key: string, change: (current: PlanTrials2027) => unknown, actorId: string) => {
    expect(key).toBe('plan_trials_2027')
    expect(actorId).toBe(ADMIN)
    const parsed = planTrials2027Schema.safeParse(change(stored))
    if (!parsed.success) throw new SiteSettingValidationError(parsed.error.issues.map((issue) => issue.message))
    stored = parsed.data
    return stored
  })
  mocks.findAccount.mockImplementation(async (kind: 'profile' | 'company', id: string) => {
    if (kind === 'profile' && id === MEMBER_ID) return { kind, id, name: 'Placeholder Member' }
    if (kind === 'company' && id === COMPANY_ID) return { kind, id, name: 'Placeholder Shipping' }
    return null
  })
})

afterEach(() => {
  vi.useRealTimers()
})

const everyAction = () => [
  setPlanTrialSwitchAction({ setting: 'trialsOutsideIndia', enabled: true }),
  setPlanTrialSwitchAction({ setting: 'refundWindow48h', enabled: true }),
  setPlanTrialSwitchAction({ setting: 'merchantChargedTrials', enabled: true }),
  addEarlyAccessAction({ kind: 'profile', account: MEMBER_ID }),
  removeEarlyAccessAction({ kind: 'profile', id: MEMBER_ID }),
  setTestTrialDaysAction({ days: '7' }),
]

describe('Free trials from 1 Jan 2027: who can change them', () => {
  it('refuses a member who is not a platform administrator, and saves nothing', async () => {
    mocks.isPlatformAdministrator.mockResolvedValue(false)
    for (const result of await Promise.all(everyAction())) expect(result).toMatchObject({ ok: false, error: expect.stringContaining('Only Sea N Shore administrators') })
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.findAccount).not.toHaveBeenCalled()
  })

  it('refuses an administrator without an authenticator app (the admin MFA gate), and saves nothing', async () => {
    mocks.enforceMfa.mockRejectedValue(new Error('NEXT_REDIRECT'))
    for (const result of await Promise.all(everyAction())) expect(result).toMatchObject({ ok: false })
    expect(mocks.enforceMfa).toHaveBeenCalledWith(ADMIN)
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('refuses a visitor who is not signed in', async () => {
    mocks.requireAwsUser.mockRejectedValue(new Error('unauthenticated'))
    for (const result of await Promise.all(everyAction())) expect(result).toMatchObject({ ok: false })
    expect(mocks.update).not.toHaveBeenCalled()
  })
})

describe('the two switches', () => {
  it('turns "Members outside India can start the auto-pay trial" on and off, saved by the administrator', async () => {
    await expect(setPlanTrialSwitchAction({ setting: 'trialsOutsideIndia', enabled: true })).resolves.toEqual({
      ok: true, message: 'Members and organizations outside India can now start the auto-pay trial.',
    })
    expect(stored).toEqual({ ...SITE_SETTING_DEFAULTS.plan_trials_2027, trialsOutsideIndia: true })
    await expect(setPlanTrialSwitchAction({ setting: 'trialsOutsideIndia', enabled: false })).resolves.toMatchObject({ ok: true, message: expect.stringContaining('no longer offered') })
    expect(stored.trialsOutsideIndia).toBe(false)
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/billing')
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/plans')
    expect(mocks.revalidatePath).not.toHaveBeenCalledWith('/refunds')
  })

  it('turns the 48-hour refund on and off and refreshes Refunds & cancellation, leaving the other fields alone', async () => {
    stored = { ...stored, earlyAccessProfileIds: [MEMBER_ID], testTrialDays: 5 }
    await expect(setPlanTrialSwitchAction({ setting: 'refundWindow48h', enabled: true })).resolves.toMatchObject({ ok: true, message: expect.stringContaining('48-hour refund is on') })
    expect(stored).toEqual({ ...SITE_SETTING_DEFAULTS.plan_trials_2027, earlyAccessProfileIds: [MEMBER_ID], testTrialDays: 5, refundWindow48h: true })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/refunds')
    await expect(setPlanTrialSwitchAction({ setting: 'refundWindow48h', enabled: false })).resolves.toMatchObject({ ok: true, message: expect.stringContaining('48-hour refund is off') })
  })

  it('owner 31 Dec: the trial fallback is off by default and refused until its database change is applied', async () => {
    expect(SITE_SETTING_DEFAULTS.plan_trials_2027.merchantChargedTrials).toBe(false)
    await expect(setPlanTrialSwitchAction({ setting: 'merchantChargedTrials', enabled: true })).resolves.toEqual({
      ok: false, error: 'This can’t be turned on yet: the database change it needs has not been applied. Nothing was changed.',
    })
    expect(mocks.update).not.toHaveBeenCalled()
    // The readiness check cannot be read: refused too, nothing saved, no names logged.
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mocks.merchantTrialsReady.mockRejectedValueOnce(new Error('db down'))
    await expect(setPlanTrialSwitchAction({ setting: 'merchantChargedTrials', enabled: true })).resolves.toMatchObject({ ok: false })
    expect(error).toHaveBeenCalledWith('plan_trials_readiness_failed', { message: 'db down' })
    error.mockRestore()
    expect(mocks.update).not.toHaveBeenCalled()

    mocks.merchantTrialsReady.mockResolvedValue(true)
    await expect(setPlanTrialSwitchAction({ setting: 'merchantChargedTrials', enabled: true })).resolves.toEqual({
      ok: true, message: 'New auto-pay trials are now charged by Sea N Shore’s billing job when the trial ends. Trials already started are not changed.',
    })
    expect(stored).toEqual({ ...SITE_SETTING_DEFAULTS.plan_trials_2027, merchantChargedTrials: true })
    // Turning it off is always allowed, without the check.
    mocks.merchantTrialsReady.mockResolvedValue(false)
    await expect(setPlanTrialSwitchAction({ setting: 'merchantChargedTrials', enabled: false })).resolves.toMatchObject({ ok: true, message: expect.stringContaining('charged by Cashfree') })
    expect(stored.merchantChargedTrials).toBe(false)
  })

  it('refuses an unknown setting or a value that is not on/off', async () => {
    await expect(setPlanTrialSwitchAction({ setting: 'earlyAccessProfileIds', enabled: true } as never)).resolves.toMatchObject({ ok: false })
    await expect(setPlanTrialSwitchAction({ setting: 'refundWindow48h', enabled: 'yes' } as never)).resolves.toMatchObject({ ok: false })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('reports a failed save as nothing changed, logging no names', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mocks.update.mockRejectedValueOnce(new Error('db down'))
    await expect(setPlanTrialSwitchAction({ setting: 'refundWindow48h', enabled: true })).resolves.toEqual({
      ok: false, error: 'We couldn’t save the setting just now. Nothing was changed. Please try again.',
    })
    expect(error).toHaveBeenCalledWith('plan_trials_setting_failed', { message: 'db down' })
    error.mockRestore()
  })
})

describe('early access (before 1 Jan 2027 only)', () => {
  it('adds a member by pasted id or admin link, shows the name back, and stores only the id', async () => {
    await expect(addEarlyAccessAction({ kind: 'profile', account: `https://seanshore.example/admin/users/${MEMBER_ID.toUpperCase()}` })).resolves.toEqual({
      ok: true, message: 'Placeholder Member can start the auto-pay trial now, before 1 Jan 2027, 00:00 IST.',
    })
    expect(mocks.findAccount).toHaveBeenCalledWith('profile', MEMBER_ID)
    expect(stored.earlyAccessProfileIds).toEqual([MEMBER_ID])
    expect(JSON.stringify(stored)).not.toContain('Placeholder')
    await expect(addEarlyAccessAction({ kind: 'profile', account: MEMBER_ID })).resolves.toEqual({
      ok: false, error: 'Placeholder Member already has early access. Nothing was changed.',
    })
    expect(stored.earlyAccessProfileIds).toEqual([MEMBER_ID])
  })

  it('adds and removes an organization', async () => {
    await expect(addEarlyAccessAction({ kind: 'company', account: ` ${COMPANY_ID} ` })).resolves.toMatchObject({ ok: true, message: expect.stringContaining('Placeholder Shipping') })
    expect(stored.earlyAccessCompanyIds).toEqual([COMPANY_ID])
    expect(stored.earlyAccessProfileIds).toEqual([])
    await expect(removeEarlyAccessAction({ kind: 'company', id: COMPANY_ID })).resolves.toEqual({ ok: true, message: 'The organization no longer has early access.' })
    expect(stored.earlyAccessCompanyIds).toEqual([])
    await expect(removeEarlyAccessAction({ kind: 'company', id: COMPANY_ID })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('not in the early-access list') })
  })

  it('refuses text without an id, an id nobody has, and a wrong kind, without saving', async () => {
    await expect(addEarlyAccessAction({ kind: 'profile', account: 'Placeholder Member' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('Paste the member’s id') })
    await expect(addEarlyAccessAction({ kind: 'profile', account: COMPANY_ID })).resolves.toEqual({ ok: false, error: 'No member has this id. Check it and try again.' })
    await expect(addEarlyAccessAction({ kind: 'company', account: MEMBER_ID })).resolves.toEqual({ ok: false, error: 'No organization has this id. Check it and try again.' })
    await expect(addEarlyAccessAction({ kind: 'course', account: MEMBER_ID } as never)).resolves.toMatchObject({ ok: false })
    await expect(removeEarlyAccessAction({ kind: 'profile', id: 'not-an-id' })).resolves.toMatchObject({ ok: false })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('shows the list limit from the setting’s own validation', async () => {
    stored = { ...stored, earlyAccessProfileIds: Array.from({ length: 50 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`) }
    await expect(addEarlyAccessAction({ kind: 'profile', account: MEMBER_ID })).resolves.toEqual({ ok: false, error: 'Keep the list under 50 accounts.' })
    expect(stored.earlyAccessProfileIds).toHaveLength(50)
  })

  it('refuses adding from the switch moment, but still removes', async () => {
    stored = { ...stored, earlyAccessProfileIds: [MEMBER_ID] }
    vi.setSystemTime(new Date('2026-12-31T18:30:00.000Z'))
    await expect(addEarlyAccessAction({ kind: 'company', account: COMPANY_ID })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('Early access ended on 1 Jan 2027, 00:00 IST') })
    expect(mocks.findAccount).not.toHaveBeenCalled()
    await expect(removeEarlyAccessAction({ kind: 'profile', id: MEMBER_ID })).resolves.toMatchObject({ ok: true })
    expect(stored.earlyAccessProfileIds).toEqual([])
  })
})

describe('test trial length', () => {
  it('saves 2 to 31 days and empty as 1 month', async () => {
    for (const [days, expected] of [['2', 2], ['31', 31], [' 14 ', 14], [7, 7]] as const) {
      await expect(setTestTrialDaysAction({ days })).resolves.toMatchObject({ ok: true, message: expect.stringContaining(`last ${expected} days`) })
      expect(stored.testTrialDays).toBe(expected)
    }
    await expect(setTestTrialDaysAction({ days: '' })).resolves.toEqual({ ok: true, message: 'Early-access trials last 1 month.' })
    expect(stored.testTrialDays).toBeNull()
    await expect(setTestTrialDaysAction({ days: null })).resolves.toMatchObject({ ok: true })
    expect(stored.testTrialDays).toBeNull()
  })

  it('refuses anything outside 2 to 31 whole days, and saves nothing', async () => {
    for (const days of ['1', '0', '32', '2.5', '-3', 'ten', '1e1', 400]) {
      await expect(setTestTrialDaysAction({ days })).resolves.toEqual({
        ok: false, error: 'Enter a whole number of days from 2 to 31, or leave it empty for 1 month.',
      })
    }
    expect(mocks.update).not.toHaveBeenCalled()
  })
})
