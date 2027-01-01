import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Admin › Billing › "Needs attention" › "Mark as checked" (owner, 31 Dec): only a platform administrator whose session
 * answered the authenticator app (or made the admin step-up) can record it. The real requirePlatformAdministratorUser
 * runs; who is signed in, the administrator role and the MFA gate are stand-ins. Placeholder data only.
 */
const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  isPlatformAdministrator: vi.fn(),
  enforcePlatformAdminMfa: vi.fn(),
  recordNeedsAttentionChecked: vi.fn(),
  withTransaction: vi.fn(),
  revalidatePath: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/admin/repository', () => ({ adminRepository: { isPlatformAdministrator: mocks.isPlatformAdministrator } }))
vi.mock('@/features/admin/mfa-gate', () => ({ enforcePlatformAdminMfa: mocks.enforcePlatformAdminMfa }))
vi.mock('@/lib/db/client', () => ({ withTransaction: mocks.withTransaction }))
vi.mock('./needs-attention-repository', () => ({ recordNeedsAttentionChecked: mocks.recordNeedsAttentionChecked }))

const { markNeedsAttentionCheckedAction } = await import('./needs-attention-actions')

const ADMIN = '11111111-1111-4111-8111-111111111111'
const KEY = 'refund_review:88888888-8888-4888-8888-888888888888'
const TX = { query: vi.fn() }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: ADMIN })
  mocks.isPlatformAdministrator.mockResolvedValue(true)
  mocks.enforcePlatformAdminMfa.mockResolvedValue(undefined)
  mocks.withTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work(TX))
  mocks.recordNeedsAttentionChecked.mockResolvedValue({ status: 'recorded', item: { key: KEY, subjectName: 'Placeholder Member' } })
})

describe('Mark as checked', () => {
  it('records the mark for a platform administrator who passed the authenticator check, and refreshes the list and the count', async () => {
    await expect(markNeedsAttentionCheckedAction({ key: KEY })).resolves.toEqual({ ok: true, message: 'Marked as checked: Placeholder Member.' })
    expect(mocks.enforcePlatformAdminMfa).toHaveBeenCalledWith(ADMIN)
    expect(mocks.recordNeedsAttentionChecked).toHaveBeenCalledWith(TX, { key: KEY, adminId: ADMIN, now: expect.any(Date) })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin', 'layout')
  })

  it('is refused for a member who is not a platform administrator, or nobody signed in', async () => {
    mocks.isPlatformAdministrator.mockResolvedValue(false)
    await expect(markNeedsAttentionCheckedAction({ key: KEY })).resolves.toEqual({ ok: false, error: 'Only Sea N Shore administrators can mark billing items as checked.' })
    mocks.requireAwsUser.mockRejectedValue(new Error('unauthenticated'))
    await expect(markNeedsAttentionCheckedAction({ key: KEY })).resolves.toMatchObject({ ok: false })
    expect(mocks.recordNeedsAttentionChecked).not.toHaveBeenCalled()
    expect(mocks.withTransaction).not.toHaveBeenCalled()
  })

  it('is refused for an administrator whose session has not answered the authenticator app (no step-up)', async () => {
    mocks.enforcePlatformAdminMfa.mockRejectedValue(new Error('NEXT_REDIRECT'))
    await expect(markNeedsAttentionCheckedAction({ key: KEY })).resolves.toMatchObject({ ok: false })
    expect(mocks.recordNeedsAttentionChecked).not.toHaveBeenCalled()
    // A failed role lookup refuses too (fail closed).
    mocks.enforcePlatformAdminMfa.mockResolvedValue(undefined)
    mocks.isPlatformAdministrator.mockRejectedValue(new Error('database down'))
    await expect(markNeedsAttentionCheckedAction({ key: KEY })).resolves.toMatchObject({ ok: false })
    expect(mocks.recordNeedsAttentionChecked).not.toHaveBeenCalled()
  })

  it('accepts only a key the list can make', async () => {
    for (const key of ['', 'refund_review:', 'charge:1', 'refund_review:a b', 42, null]) {
      await expect(markNeedsAttentionCheckedAction({ key } as never)).resolves.toMatchObject({ ok: false })
    }
    await expect(markNeedsAttentionCheckedAction(undefined as never)).resolves.toMatchObject({ ok: false })
    expect(mocks.recordNeedsAttentionChecked).not.toHaveBeenCalled()
  })

  it('says so when the item was already checked, or no longer needs attention', async () => {
    mocks.recordNeedsAttentionChecked.mockResolvedValueOnce({ status: 'already_checked' })
    await expect(markNeedsAttentionCheckedAction({ key: KEY })).resolves.toEqual({ ok: true, message: 'This item was already marked as checked.' })
    mocks.recordNeedsAttentionChecked.mockResolvedValueOnce({ status: 'not_found' })
    await expect(markNeedsAttentionCheckedAction({ key: KEY })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('no longer needs attention') })
  })

  it('reports a database failure without claiming anything was recorded', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mocks.withTransaction.mockRejectedValue(new Error('connection lost'))
    await expect(markNeedsAttentionCheckedAction({ key: KEY })).resolves.toEqual({ ok: false, error: 'It could not be marked as checked just now. Nothing was changed. Please try again.' })
    expect(error).toHaveBeenCalledWith('billing_needs_attention_check_failed', { message: 'connection lost' })
    error.mockRestore()
  })
})
