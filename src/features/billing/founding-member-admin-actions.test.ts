import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(async (): Promise<{ id: string }> => ({ id: '99999999-9999-4999-8999-999999999999' })),
  setSetting: vi.fn(),
  refund: vi.fn(),
  finishAccess: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/features/admin/access', () => ({ requirePlatformAdministratorUser: mocks.requireAdmin }))
vi.mock('@/features/site-settings/repository', async (original) => ({
  ...(await original<object>()),
  siteSettingsRepository: { set: mocks.setSetting },
}))
vi.mock('./founding-member-runtime', () => ({ foundingMemberService: { refund: mocks.refund, finishAccess: mocks.finishAccess } }))

const { saveFoundingMemberSettingsAction, refundFoundingMemberOrderAction, finishFoundingMemberOrderAction } = await import('./founding-member-admin-actions')
const { SiteSettingValidationError } = await import('@/features/site-settings/repository')
const { RefundFailedError } = await import('@/features/payments/event-payment-service')
const { LifetimeRefundRefusedError } = await import('./founding-member-repository')

const ORDER = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAdmin.mockResolvedValue({ id: '99999999-9999-4999-8999-999999999999' })
})

describe('Founding Member admin actions', () => {
  it('refuse anyone who is not a platform administrator, without doing anything', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('admin_forbidden'))
    const refused = { ok: false, error: 'Only Sea N Shore administrators can do this.' }
    await expect(saveFoundingMemberSettingsAction({ enabled: true, seatLimit: 10, endsAt: null })).resolves.toEqual(refused)
    await expect(refundFoundingMemberOrderAction({ orderId: ORDER, reason: 'test reason' })).resolves.toEqual(refused)
    await expect(finishFoundingMemberOrderAction({ orderId: ORDER })).resolves.toEqual(refused)
    expect(mocks.setSetting).not.toHaveBeenCalled()
    expect(mocks.refund).not.toHaveBeenCalled()
    expect(mocks.finishAccess).not.toHaveBeenCalled()
  })

  it('save the switch, places and end date with the administrator, and show the schema’s message when refused', async () => {
    mocks.setSetting.mockResolvedValueOnce({ enabled: false, seatLimit: 10, endsAt: null })
    await expect(saveFoundingMemberSettingsAction({ enabled: false, seatLimit: 10, endsAt: null })).resolves.toEqual({ ok: true, message: 'Saved. The Founding Member plan is off.' })
    expect(mocks.setSetting).toHaveBeenCalledWith('founding_member_plan', { enabled: false, seatLimit: 10, endsAt: null }, '99999999-9999-4999-8999-999999999999')

    mocks.setSetting.mockRejectedValueOnce(new SiteSettingValidationError(['Set the end date before switching the Founding Member plan on.']))
    await expect(saveFoundingMemberSettingsAction({ enabled: true, seatLimit: 10, endsAt: null })).resolves.toEqual({ ok: false, error: 'Set the end date before switching the Founding Member plan on.' })

    await expect(saveFoundingMemberSettingsAction({ enabled: 'yes' })).resolves.toMatchObject({ ok: false })
  })

  it('refund with a reason, as the administrator, at any time', async () => {
    await expect(refundFoundingMemberOrderAction({ orderId: ORDER, reason: ' ' })).resolves.toMatchObject({ ok: false })
    await expect(refundFoundingMemberOrderAction({ orderId: 'not-an-id', reason: 'duplicate' })).resolves.toMatchObject({ ok: false })
    expect(mocks.refund).not.toHaveBeenCalled()

    mocks.refund.mockResolvedValueOnce({ state: 'refunded' })
    await expect(refundFoundingMemberOrderAction({ orderId: ORDER, reason: 'asked by email' })).resolves.toMatchObject({ ok: true, message: expect.stringContaining('Refunded in full') })
    expect(mocks.refund).toHaveBeenCalledWith({ orderId: ORDER, actor: { type: 'admin', profileId: '99999999-9999-4999-8999-999999999999' }, reason: 'admin: asked by email' })
    // No 7-day limit and no member check for administrators.
    expect(mocks.refund.mock.calls[0]![0]).not.toHaveProperty('memberProfileId')

    mocks.refund.mockResolvedValueOnce({ state: 'pending' })
    await expect(refundFoundingMemberOrderAction({ orderId: ORDER, reason: 'asked by email' })).resolves.toMatchObject({ ok: true, message: expect.stringContaining('Refund started') })

    mocks.refund.mockRejectedValueOnce(new RefundFailedError(null))
    await expect(refundFoundingMemberOrderAction({ orderId: ORDER, reason: 'asked by email' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('Nothing changed') })

    mocks.refund.mockRejectedValueOnce(new LifetimeRefundRefusedError('already_refunded'))
    await expect(refundFoundingMemberOrderAction({ orderId: ORDER, reason: 'asked by email' })).resolves.toEqual({ ok: false, error: 'This payment has already been refunded.' })
  })

  it('Finish reports whether the lifetime plan started', async () => {
    mocks.finishAccess.mockResolvedValueOnce('active')
    await expect(finishFoundingMemberOrderAction({ orderId: ORDER })).resolves.toEqual({ ok: true, message: 'The lifetime plan has started.' })
    mocks.finishAccess.mockResolvedValueOnce('finishing')
    await expect(finishFoundingMemberOrderAction({ orderId: ORDER })).resolves.toMatchObject({ ok: false })
    expect(mocks.finishAccess).toHaveBeenCalledWith(ORDER)
  })
})

describe('Founding Member: website only (owner, 29 Dec 2026: app-store payment rules)', () => {
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? files(path) : [path]
    })
  }

  it('no app (mobile API) route offers or sells the plan', () => {
    const offenders = files('src/app/api/mobile')
      .filter((path) => /\.(ts|tsx)$/.test(path))
      .filter((path) => /founding-member-(actions|admin-actions|service|runtime|checkout|card|terms)|startFoundingMemberCheckout|FoundingMemberCard/.test(readFileSync(path, 'utf8')))
    expect(offenders).toEqual([])
  })
})
