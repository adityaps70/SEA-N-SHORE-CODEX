import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ requireAdmin: vi.fn(), create: vi.fn(), setDisabled: vi.fn(), revalidatePath: vi.fn(), setSetting: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/admin/access', () => ({ requirePlatformAdministratorUser: mocks.requireAdmin }))
vi.mock('@/features/site-settings/repository', () => ({ siteSettingsRepository: { set: mocks.setSetting } }))
vi.mock('./plan-coupon-repository', async (importOriginal) => ({
  ...(await importOriginal() as object),
  planCouponRepository: { create: mocks.create, setDisabled: mocks.setDisabled },
}))

import { createPlanCouponAction, setPartialDiscountCouponsAction, setPlanCouponDisabledAction } from './plan-coupon-actions'
import { PlanCouponExistsError } from './plan-coupon-repository'

const form = {
  code: 'welcome3', note: null, planCodes: ['creator_pro'], intervals: ['month'], discountKind: 'free_months', percentOff: null, freeMonths: 3,
  periods: 1, newSubscribersOnly: true, usageLimit: 100, perSubjectLimit: 1, validFrom: null, validUntil: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAdmin.mockResolvedValue({ id: '11111111-1111-4111-8111-111111111111' })
})

describe('Admin › Billing › Coupons (owner 30 Nov)', () => {
  it('only platform administrators create or change coupons', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('forbidden'))
    await expect(createPlanCouponAction(form)).resolves.toMatchObject({ ok: false })
    await expect(setPlanCouponDisabledAction({ id: '22222222-2222-4222-8222-222222222222', disabled: true })).resolves.toMatchObject({ ok: false })
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.setDisabled).not.toHaveBeenCalled()
  })

  it('creates a coupon with the new-subscribers tickbox and limits, and shows field errors', async () => {
    mocks.create.mockResolvedValue({ code: 'WELCOME3' })
    await expect(createPlanCouponAction(form)).resolves.toEqual({ ok: true, message: 'WELCOME3 is ready to use.' })
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ code: 'WELCOME3', newSubscribersOnly: true, usageLimit: 100, perSubjectLimit: 1 }), '11111111-1111-4111-8111-111111111111')
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/billing/coupons')

    // Plan coupons, Part B: 1–99% off for N payments is accepted; anything outside 1–100 is refused on the field.
    mocks.create.mockResolvedValue({ code: 'TWENTY' })
    await expect(createPlanCouponAction({ ...form, code: 'twenty', discountKind: 'percent', percentOff: 20, freeMonths: null, periods: 3 }))
      .resolves.toEqual({ ok: true, message: 'TWENTY is ready to use.' })
    expect(mocks.create).toHaveBeenLastCalledWith(expect.objectContaining({ code: 'TWENTY', discountKind: 'percent', percentOff: 20, periods: 3, freeMonths: null }), '11111111-1111-4111-8111-111111111111')
    for (const percentOff of [0, 101, 12.5]) {
      await expect(createPlanCouponAction({ ...form, discountKind: 'percent', percentOff, freeMonths: null }))
        .resolves.toMatchObject({ ok: false, fieldErrors: { percentOff: expect.any(String) } })
    }
    expect(mocks.create).toHaveBeenCalledTimes(2)
    mocks.create.mockRejectedValue(new PlanCouponExistsError())
    await expect(createPlanCouponAction(form)).resolves.toMatchObject({ ok: false, fieldErrors: { code: 'A coupon with this code already exists.' } })
  })

  it('switches a coupon off and on', async () => {
    mocks.setDisabled.mockResolvedValue({ code: 'WELCOME3' })
    await expect(setPlanCouponDisabledAction({ id: '22222222-2222-4222-8222-222222222222', disabled: true }))
      .resolves.toEqual({ ok: true, message: 'WELCOME3 is off. Members can no longer use it.' })
    await expect(setPlanCouponDisabledAction({ id: 'nope', disabled: true })).resolves.toMatchObject({ ok: false })
  })

  it('switches partial-discount coupons for members on or off (owner 2 Dec): administrators only, saved with who changed it', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('forbidden'))
    await expect(setPartialDiscountCouponsAction({ enabled: true })).resolves.toMatchObject({ ok: false })
    expect(mocks.setSetting).not.toHaveBeenCalled()

    mocks.setSetting.mockImplementation(async (_key: string, value: unknown) => value)
    await expect(setPartialDiscountCouponsAction({ enabled: true })).resolves.toEqual({ ok: true, message: 'Partial-discount coupons are on for members.' })
    expect(mocks.setSetting).toHaveBeenLastCalledWith('partial_discount_coupons', { enabledForMembers: true }, '11111111-1111-4111-8111-111111111111')
    await expect(setPartialDiscountCouponsAction({ enabled: false })).resolves.toMatchObject({ ok: true, message: expect.stringContaining('off for members') })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/billing/coupons')
    await expect(setPartialDiscountCouponsAction({ enabled: 'yes' } as never)).resolves.toMatchObject({ ok: false })
    mocks.setSetting.mockRejectedValueOnce(new Error('db down'))
    await expect(setPartialDiscountCouponsAction({ enabled: true })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('Nothing was changed') })
  })
})
