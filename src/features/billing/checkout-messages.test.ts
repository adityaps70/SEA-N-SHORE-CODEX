import { describe, expect, it } from 'vitest'
import { AUTHORIZATION_LINE, autoPaySetupLines, setupFor } from './checkout-messages'

const BANK_WITH_CHECK = 'Paying from a bank account? There’s no ₹1 check. Your bank takes a few working days to approve the auto-pay. We’ll email you once it’s approved, and your first payment is taken after that.'
const BANK = 'Paying from a bank account? Your bank takes a few working days to approve the auto-pay. We’ll email you once it’s approved, and your first payment is taken after that.'
import { formatMoney } from '@/features/payments/currency'
import { INTERVAL_LABELS, type BillingInterval } from './plans'

/**
 * Owner (7 Dec): "What you'll see when you set up auto-pay": the ₹1 check, the limit the UPI app shows, and when the
 * first real payment is taken, for the exact plan, interval, trial and coupon.
 */
describe('what the member sees when setting up auto-pay (owner 7 Dec)', () => {
  it('a trial (first payment later): the ₹1 check, the yearly limit, and the first payment on the day the trial ends', () => {
    const setup = setupFor({ amount: 99900, interval: 'year', startsOn: '8 Jan 2027' })
    expect(setup).toEqual({ notice: { amountLabel: '₹999', on: '8 Jan 2027', limitLabel: '₹999', per: 'per year' }, authorization: true })
    expect(autoPaySetupLines(setup!.notice, setup!.authorization)).toEqual([
      'Cashfree takes ₹1 now to check your auto-pay. It’s refunded in 3–5 working days.',
      'Your UPI app will show an auto-pay limit of up to ₹999 per year. That’s the most that can ever be taken, not a charge.',
      'Your first real payment of ₹999 is taken on 8 Jan 2027.',
      BANK_WITH_CHECK,
    ])
  })

  it('no trial: no ₹1 check is asked for, and the first payment is taken within 4 days of approving (owner 7 Dec)', () => {
    const setup = setupFor({ amount: 9900, interval: 'month', startsOn: null })
    expect(setup?.authorization).toBe(false)
    expect(autoPaySetupLines(setup!.notice, setup!.authorization)).toEqual([
      'Your UPI app will show an auto-pay limit of up to ₹99 per month. That’s the most that can ever be taken, not a charge.',
      'Your first payment of ₹99 is taken within 4 days of approving auto-pay.',
      BANK,
    ])
  })

  it('a free-month coupon: the ₹1 check and the full price after the free time, from the server’s preview', () => {
    const couponFirstCharge = { amountLabel: '₹99', on: '7 Feb 2027', limitLabel: '₹99', per: 'per month' }
    const setup = setupFor({ amount: 9900, interval: 'month', startsOn: null, couponFirstCharge })
    expect(setup).toEqual({ notice: couponFirstCharge, authorization: true })
    expect(autoPaySetupLines(setup!.notice, setup!.authorization)).toEqual([
      AUTHORIZATION_LINE,
      'Your UPI app will show an auto-pay limit of up to ₹99 per month. That’s the most that can ever be taken, not a charge.',
      'Your first real payment of ₹99 is taken on 7 Feb 2027.',
      BANK_WITH_CHECK,
    ])
  })

  it('a % coupon: the full price as the UPI limit, the discounted amount for the first payments, and the emails', () => {
    const couponFirstCharge = { amountLabel: '₹5', on: '8 Dec 2026', discounted: true, discountPayments: 2, limitLabel: '₹10', per: 'per day' }
    const setup = setupFor({ amount: 1000, interval: 'day', startsOn: null, couponFirstCharge })
    expect(autoPaySetupLines(setup!.notice, setup!.authorization)).toEqual([
      AUTHORIZATION_LINE,
      'Your UPI app will show up to ₹10 per day (the full price). We only take ₹5 for the first 2 payments and email you before each one.',
      'Your first real payment of ₹5 is taken on 8 Dec 2026.',
      BANK_WITH_CHECK,
    ])
    // One discounted payment, taken straight after approval (no date yet).
    expect(autoPaySetupLines({ ...couponFirstCharge, discountPayments: 1, on: null })).toEqual([
      AUTHORIZATION_LINE,
      'Your UPI app will show up to ₹10 per day (the full price). We only take ₹5 for the first payment and email you before each one.',
      'Your first real payment of ₹5 is taken about a day after you approve auto-pay.',
      BANK_WITH_CHECK,
    ])
  })

  it('a bank account (eNACH) once approved: no ₹1 line, the bank shows the limit, and no promised date without one', () => {
    const notice = { amountLabel: '₹99', on: null, limitLabel: '₹99', per: 'per month' }
    expect(autoPaySetupLines(notice, false, { method: 'enach', after: true })).toEqual([
      'Your bank shows an auto-pay limit of up to ₹99 per month. That’s the most that can ever be taken, not a charge.',
      'Your first payment of ₹99 is taken in the next few working days.',
    ])
    // A trial or a free-time coupon asks for the check, but a bank mandate's check is ₹0: still no ₹1 line.
    expect(autoPaySetupLines({ ...notice, on: '7 Feb 2027' }, true, { method: 'pnach', after: true })).toEqual([
      'Your bank shows an auto-pay limit of up to ₹99 per month. That’s the most that can ever be taken, not a charge.',
      'Your first payment of ₹99 is taken on 7 Feb 2027.',
    ])
    // UPI once approved: the no-trial line stays "within 4 days", and the bank line is not repeated.
    expect(autoPaySetupLines(notice, false, { method: 'upi', after: true })).toEqual([
      'Your UPI app shows an auto-pay limit of up to ₹99 per month. That’s the most that can ever be taken, not a charge.',
      'Your first payment of ₹99 is taken within 4 days of approving auto-pay.',
    ])
  })

  it.each<[BillingInterval, number, string]>([
    ['day', 1000, 'up to ₹10 per day'],
    ['month', 9900, 'up to ₹99 per month'],
    ['half_year', 1000000, 'up to ₹10,000 per 6 months'],
    ['year', 1499900, 'up to ₹14,999 per year'],
  ])('each interval: %s shows its own limit', (interval, amount, limit) => {
    const setup = setupFor({ amount, interval, startsOn: '1 Mar 2027' })!
    const lines = autoPaySetupLines(setup.notice, setup.authorization)
    expect(lines[1]).toBe(`Your UPI app will show an auto-pay limit of ${limit}. That’s the most that can ever be taken, not a charge.`)
    expect(lines[2]).toBe(`Your first real payment of ${formatMoney(amount, 'INR')} is taken on 1 Mar 2027.`)
    expect(setup.notice.per).toBe(INTERVAL_LABELS[interval].per)
  })

  it('shows nothing for an interval without a price', () => {
    expect(setupFor({ amount: null, interval: 'half_year', startsOn: null })).toBeNull()
  })
})
