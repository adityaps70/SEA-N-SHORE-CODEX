import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  revalidatePath: vi.fn(),
  updateLimits: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/lib/db/client', () => ({ query: vi.fn(), withTransaction: vi.fn() }))
vi.mock('./promo-code-repository', async () => {
  const actual = await vi.importActual<typeof import('./promo-code-repository')>('./promo-code-repository')
  return { PromoLimitsError: actual.PromoLimitsError, promoCodeRepository: { updateLimits: mocks.updateLimits } }
})

import { updatePromoCodeLimits } from './promo-code-actions'
import { PromoLimitsError } from './promo-code-repository'

const userId = '11111111-1111-4111-8111-111111111111'
const codeId = '66666666-6666-4666-8666-666666666666'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: userId })
  mocks.updateLimits.mockResolvedValue({ used: 0, validUntil: null })
})

describe('updatePromoCodeLimits (owner, 28 Dec)', () => {
  it('saves the total uses and end date as the signed-in member, and refreshes the page', async () => {
    const input = { codeId, usageLimit: 25, validUntil: '2027-01-31T18:29:59.000Z' }
    await expect(updatePromoCodeLimits(input)).resolves.toEqual({ ok: true })
    expect(mocks.updateLimits).toHaveBeenCalledWith(userId, input)
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/learn/studio/promo-codes')
  })

  it('refuses bad input before touching the database', async () => {
    const result = await updatePromoCodeLimits({ codeId, usageLimit: 0, validUntil: null })
    expect(result).toMatchObject({ ok: false, error: 'Please correct the highlighted fields.', fieldErrors: { usageLimit: [expect.any(String)] } })
    expect(mocks.updateLimits).not.toHaveBeenCalled()
  })

  it('explains the floor, the start date, and a code that is not the member\'s own', async () => {
    mocks.updateLimits.mockRejectedValueOnce(new PromoLimitsError('promo_limit_below_used', 3))
    await expect(updatePromoCodeLimits({ codeId, usageLimit: 2, validUntil: null })).resolves.toEqual({
      ok: false, error: 'This code has already been used 3 times. Set the total uses to at least 3, or leave it empty for no limit.',
    })
    mocks.updateLimits.mockRejectedValueOnce(new PromoLimitsError('promo_end_before_start', 0))
    await expect(updatePromoCodeLimits({ codeId, usageLimit: null, validUntil: null, endNow: true })).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/after the start date/) })
    mocks.updateLimits.mockRejectedValueOnce(new Error('promo_code_not_found'))
    await expect(updatePromoCodeLimits({ codeId, usageLimit: null, validUntil: null })).resolves.toEqual({ ok: false, error: 'We could not find this code. Reload the page and try again.' })
  })
})
