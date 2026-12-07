import { describe, expect, it } from 'vitest'
import { setupConfirmationEmail, setupConfirmationLines, type SetupConfirmationInput } from './setup-confirmation'

/** Owner (7 Dec): the "auto-pay is set up" email carries the same lines as the box on the billing page. */
const yearly: SetupConfirmationInput['checkout'] = {
  planCode: 'creator_pro', interval: 'year', amountMinor: 99900, chargeMode: 'auto', couponAmountMinor: null, couponPayments: null,
  startsAt: '2027-01-07T18:30:00.000Z', nextChargeAt: '2027-01-07T18:30:00.000Z', paymentMethod: 'upi',
}

describe('the "auto-pay is set up" email (owner 7 Dec)', () => {
  it('a trial: the ₹1 check (taken), the UPI limit, and the first real payment on the day the trial ends', () => {
    expect(setupConfirmationLines({ checkout: yearly, firstScheduledFor: null, firstPaidAt: null })).toEqual([
      'Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.',
      'Your UPI app shows an auto-pay limit of up to ₹999 per year. That’s the most that can ever be taken, not a charge.',
      'Your first real payment of ₹999 is taken on 8 Jan 2027.',
    ])
  })

  it('a bank account (eNACH) mandate: no ₹1 check (always ₹0 at Cashfree), and the bank shows the limit', () => {
    expect(setupConfirmationLines({ checkout: { ...yearly, paymentMethod: 'enach' }, firstScheduledFor: null, firstPaidAt: null })).toEqual([
      'Your bank shows an auto-pay limit of up to ₹999 per year. That’s the most that can ever be taken, not a charge.',
      'Your first payment of ₹999 is taken on 8 Jan 2027.',
    ])
  })

  it('a card mandate: the card issuer shows the limit', () => {
    expect(setupConfirmationLines({ checkout: { ...yearly, paymentMethod: 'card' }, firstScheduledFor: null, firstPaidAt: null })[1])
      .toBe('Your card issuer shows an auto-pay limit of up to ₹999 per year. That’s the most that can ever be taken, not a charge.')
  })

  it('a first payment Cashfree already took is told in the past, with its date', () => {
    const now = { ...yearly, startsAt: null, nextChargeAt: '2028-01-03T06:00:00.000Z' }
    expect(setupConfirmationLines({ checkout: now, firstScheduledFor: null, firstPaidAt: '2027-01-03T06:00:00.000Z' })).toEqual([
      'Your UPI app shows an auto-pay limit of up to ₹999 per year. That’s the most that can ever be taken, not a charge.',
      'Your first payment of ₹999 was taken on 3 Jan 2027.',
    ])
  })

  it('a % coupon charged by Sea N Shore: the full price as the limit, the discounted first payment on its date', () => {
    const daily = { ...yearly, interval: 'day' as const, amountMinor: 1000, chargeMode: 'merchant' as const, couponAmountMinor: 500, couponPayments: 2, startsAt: null, nextChargeAt: null }
    const email = setupConfirmationEmail({ checkout: daily, firstScheduledFor: '2026-12-08T10:41:00.000Z', firstPaidAt: null, siteUrl: 'https://seanshore.example' })
    expect(email.subject).toBe('Creator Pro: auto-pay is set up')
    expect(email.text).toBe([
      'Your auto-pay for Creator Pro (daily) is set up. Here is what you’ll see:',
      [
        '1. Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.',
        '2. Your UPI app shows up to ₹10 per day (the full price). We only take ₹5 for the first 2 payments and email you before each one.',
        '3. Your first real payment of ₹5 is taken on 8 Dec 2026.',
      ].join('\n'),
      'You don’t need to do anything. To stop future payments, turn off auto-renew on your billing page.',
      'https://seanshore.example/settings/billing',
      'You get this email because you set up auto-pay for this plan on Sea N Shore.',
    ].join('\n\n'))
    expect(email.html).toContain('<ol style=')
    expect(email.html).toContain('href="https://seanshore.example/settings/billing"')
  })
})
