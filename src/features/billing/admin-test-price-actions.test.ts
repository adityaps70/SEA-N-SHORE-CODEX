import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Owner (2 Dec): Admin › Billing › "Test price (admins only)" for the supervised live test of Plan coupons Part B. */
const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  createAdminTestPrice: vi.fn(),
  deactivateAdminTestPrice: vi.fn(),
  replacePlanPrice: vi.fn(),
  revalidatePath: vi.fn(),
  revalidatePlanPrices: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/admin/access', () => ({ requirePlatformAdministratorUser: mocks.requireAdmin }))
vi.mock('@/lib/db/client', () => ({ withTransaction: async <T,>(work: (tx: unknown) => Promise<T>) => work({}) }))
vi.mock('./plan-price-cache', () => ({ revalidatePlanPrices: mocks.revalidatePlanPrices }))
vi.mock('./subscription-repository', async (importOriginal) => ({
  ...(await importOriginal() as object),
  createAdminTestPrice: mocks.createAdminTestPrice,
  deactivateAdminTestPrice: mocks.deactivateAdminTestPrice,
  replacePlanPrice: mocks.replacePlanPrice,
}))
vi.mock('./subscription-service', () => ({ subscriptionService: {}, billingPaths: () => [], BillingGatewayError: class extends Error {}, BillingNotConfiguredError: class extends Error {}, NothingToCancelError: class extends Error {} }))
vi.mock('./trial-service', () => ({ trialService: {} }))

const { createAdminTestPriceAction, switchOffAdminTestPriceAction, updatePlanPriceAction } = await import('./admin-actions')

const adminId = '11111111-1111-4111-8111-111111111111'
const priceId = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAdmin.mockResolvedValue({ id: adminId })
})

describe('admin-only test prices', () => {
  it('only platform administrators create or switch off a test price', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('admin_forbidden'))
    await expect(createAdminTestPriceAction({ plan: 'creator_pro', amount: '10' })).resolves.toMatchObject({ ok: false })
    await expect(switchOffAdminTestPriceAction({ priceId })).resolves.toMatchObject({ ok: false })
    expect(mocks.createAdminTestPrice).not.toHaveBeenCalled()
    expect(mocks.deactivateAdminTestPrice).not.toHaveBeenCalled()
  })

  it('creates a daily test price of at least ₹10, labelled for admins only, without touching the public price cache', async () => {
    mocks.createAdminTestPrice.mockResolvedValue({ id: priceId, planCode: 'creator_pro', interval: 'day', amountMinor: 1000, adminOnly: true })
    await expect(createAdminTestPriceAction({ plan: 'creator_pro', amount: '10' })).resolves.toEqual({
      ok: true, message: 'Test price (admins only) for Creator Pro: ₹10 per day. Only administrators can see and use it.',
    })
    expect(mocks.createAdminTestPrice).toHaveBeenCalledWith({}, { plan: 'creator_pro', amountMinor: 1000, adminId })
    expect(mocks.revalidatePlanPrices).not.toHaveBeenCalled()
    for (const amount of ['9.99', '0', 'ten', '10000001']) {
      await expect(createAdminTestPriceAction({ plan: 'creator_pro', amount })).resolves.toMatchObject({ ok: false })
    }
    await expect(createAdminTestPriceAction({ plan: 'basic', amount: '10' })).resolves.toMatchObject({ ok: false })
    expect(mocks.createAdminTestPrice).toHaveBeenCalledTimes(1)
  })

  it('switches a test price off', async () => {
    mocks.deactivateAdminTestPrice.mockResolvedValue({ id: priceId, planCode: 'creator_pro', interval: 'day', amountMinor: 1000, adminOnly: true })
    await expect(switchOffAdminTestPriceAction({ priceId })).resolves.toEqual({ ok: true, message: 'The Creator Pro test price is off.' })
    mocks.deactivateAdminTestPrice.mockResolvedValue(null)
    await expect(switchOffAdminTestPriceAction({ priceId })).resolves.toEqual({ ok: false, error: 'This test price is already off.' })
  })

  it('never lets a member price use the daily interval', async () => {
    await expect(updatePlanPriceAction({ plan: 'creator_pro', interval: 'day', amount: '10' })).resolves.toMatchObject({ ok: false })
    expect(mocks.replacePlanPrice).not.toHaveBeenCalled()
  })
})
