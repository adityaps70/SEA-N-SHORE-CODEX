import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ requireAdmin: vi.fn(), create: vi.fn(), setDisabled: vi.fn(), revalidatePath: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/admin/access', () => ({ requirePlatformAdministratorUser: mocks.requireAdmin }))
vi.mock('./plan-coupon-repository', async (importOriginal) => ({
  ...(await importOriginal() as object),
  planCouponRepository: { create: mocks.create, setDisabled: mocks.setDisabled },
}))

import { createPlanCouponAction, setPlanCouponDisabledAction } from './plan-coupon-actions'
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

    await expect(createPlanCouponAction({ ...form, discountKind: 'percent', percentOff: 20, freeMonths: null }))
      .resolves.toMatchObject({ ok: false, fieldErrors: { percentOff: expect.stringContaining('next update') } })
    mocks.create.mockRejectedValue(new PlanCouponExistsError())
    await expect(createPlanCouponAction(form)).resolves.toMatchObject({ ok: false, fieldErrors: { code: 'A coupon with this code already exists.' } })
  })

  it('switches a coupon off and on', async () => {
    mocks.setDisabled.mockResolvedValue({ code: 'WELCOME3' })
    await expect(setPlanCouponDisabledAction({ id: '22222222-2222-4222-8222-222222222222', disabled: true }))
      .resolves.toEqual({ ok: true, message: 'WELCOME3 is off. Members can no longer use it.' })
    await expect(setPlanCouponDisabledAction({ id: 'nope', disabled: true })).resolves.toMatchObject({ ok: false })
  })
})
