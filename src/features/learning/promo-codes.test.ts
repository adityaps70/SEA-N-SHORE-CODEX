import { describe, expect, it } from 'vitest'
import { freePromoCodeWarning, isHundredPercentCode, normalisePromoCode, percentBasisPoints, promoCodeLimitsInputSchema, promoDiscount, promoTermsLabel, type PromoCodeTerms } from './promo-codes'

const percent = (percentOff: string, extra: Partial<PromoCodeTerms> = {}): PromoCodeTerms => ({
  discountType: 'percent', percentOff, amountOffMinor: null, currency: null, maxDiscountMinor: null, ...extra,
})
const fixed = (amountOffMinor: number, currency: 'INR' | 'USD', extra: Partial<PromoCodeTerms> = {}): PromoCodeTerms => ({
  discountType: 'fixed', percentOff: null, amountOffMinor, currency, maxDiscountMinor: null, ...extra,
})

describe('promo code maths (round C, C2)', () => {
  it('normalises typed codes and reads percentages as basis points', () => {
    expect(normalisePromoCode('  sire20 ')).toBe('SIRE20')
    expect(percentBasisPoints('20')).toBe(2000)
    expect(percentBasisPoints('12.5')).toBe(1250)
    expect(percentBasisPoints('0')).toBeNull()
    expect(percentBasisPoints('100.01')).toBeNull()
    expect(percentBasisPoints('abc')).toBeNull()
  })

  it('takes a percentage off, rounding the discount down', () => {
    expect(promoDiscount(percent('20'), 100_000, 'INR')).toEqual({ ok: true, discountMinor: 20_000, amountMinor: 80_000 })
    expect(promoDiscount(percent('33.33'), 999, 'INR')).toEqual({ ok: true, discountMinor: 332, amountMinor: 667 })
  })

  it('caps the discount at the maximum and never charges below ₹1 or $1', () => {
    expect(promoDiscount(percent('50', { currency: 'INR', maxDiscountMinor: 10_000 }), 100_000, 'INR')).toMatchObject({ discountMinor: 10_000, amountMinor: 90_000 })
    expect(promoDiscount(percent('100'), 50_000, 'INR')).toMatchObject({ amountMinor: 100 })
    expect(promoDiscount(fixed(10_000, 'USD'), 5_000, 'USD')).toMatchObject({ amountMinor: 100 })
  })

  it('refuses an amount in another currency and a price already at the floor', () => {
    expect(promoDiscount(fixed(500, 'USD'), 100_000, 'INR')).toEqual({ ok: false, reason: 'promo_currency' })
    expect(promoDiscount(percent('20'), 100, 'INR')).toEqual({ ok: false, reason: 'promo_no_discount' })
  })

  it('describes the terms in plain words', () => {
    expect(promoTermsLabel(percent('20'))).toBe('20% off')
    expect(promoTermsLabel(percent('20', { currency: 'INR', maxDiscountMinor: 100_000 }))).toMatch(/^20% off, up to ₹1,000/)
  })

  it('makes the price free only when allowed (0132) and the discount covers all of it; anything less keeps the ₹1 / $1 floor', () => {
    expect(promoDiscount(percent('100'), 50_000, 'INR', { allowFree: true })).toEqual({ ok: true, discountMinor: 50_000, amountMinor: 0 })
    expect(promoDiscount(fixed(60_000, 'INR'), 50_000, 'INR', { allowFree: true })).toEqual({ ok: true, discountMinor: 50_000, amountMinor: 0 })
    expect(promoDiscount(fixed(50_000, 'INR'), 50_000, 'INR', { allowFree: true })).toEqual({ ok: true, discountMinor: 50_000, amountMinor: 0 })
    // Leaves 50 paise: still ₹1.
    expect(promoDiscount(fixed(49_950, 'INR'), 50_000, 'INR', { allowFree: true })).toEqual({ ok: true, discountMinor: 49_900, amountMinor: 100 })
    // A maximum discount that leaves something to pay is not free.
    expect(promoDiscount(percent('100', { currency: 'INR', maxDiscountMinor: 10_000 }), 50_000, 'INR', { allowFree: true })).toEqual({ ok: true, discountMinor: 10_000, amountMinor: 40_000 })
    expect(promoDiscount(percent('99.99'), 50_000, 'INR', { allowFree: true })).toMatchObject({ amountMinor: 100 })
    // Before 0132: never free.
    expect(promoDiscount(percent('100'), 50_000, 'INR')).toEqual({ ok: true, discountMinor: 49_900, amountMinor: 100 })
    expect(promoDiscount(percent('100'), 5_000, 'USD', { allowFree: false })).toMatchObject({ amountMinor: 100 })
  })

  it('warns about a 100% code with no total limit or no end date', () => {
    const message = 'This code makes the course free for anyone who has it. Set a total limit and an end date.'
    expect(isHundredPercentCode(percent('100'))).toBe(true)
    expect(isHundredPercentCode(percent('100.00'))).toBe(true)
    expect(isHundredPercentCode(percent('100', { currency: 'INR', maxDiscountMinor: 1_000 }))).toBe(false)
    expect(isHundredPercentCode(percent('50'))).toBe(false)
    expect(freePromoCodeWarning({ terms: percent('100'), usageLimit: null, validUntil: null })).toBe(message)
    expect(freePromoCodeWarning({ terms: percent('100'), usageLimit: 50, validUntil: null })).toBe(message)
    expect(freePromoCodeWarning({ terms: percent('100'), usageLimit: null, validUntil: '2027-01-31T18:29:59.000Z' })).toBe(message)
    expect(freePromoCodeWarning({ terms: percent('100'), usageLimit: 50, validUntil: '2027-01-31T18:29:59.000Z' })).toBeNull()
    expect(freePromoCodeWarning({ terms: percent('20'), usageLimit: null, validUntil: null })).toBeNull()
  })

  it('checks the edit of a code\'s total uses and end date', () => {
    const codeId = '66666666-6666-4666-8666-666666666666'
    expect(promoCodeLimitsInputSchema.safeParse({ codeId, usageLimit: null, validUntil: null }).success).toBe(true)
    expect(promoCodeLimitsInputSchema.safeParse({ codeId, usageLimit: 10, validUntil: '2027-01-31T18:29:59.000Z', endNow: false }).success).toBe(true)
    expect(promoCodeLimitsInputSchema.safeParse({ codeId, usageLimit: 0, validUntil: null }).success).toBe(false)
    expect(promoCodeLimitsInputSchema.safeParse({ codeId, usageLimit: 2.5, validUntil: null }).success).toBe(false)
    expect(promoCodeLimitsInputSchema.safeParse({ codeId: 'x', usageLimit: null, validUntil: null }).success).toBe(false)
    expect(promoCodeLimitsInputSchema.safeParse({ codeId, usageLimit: null, validUntil: 'tomorrow' }).success).toBe(false)
  })
})
