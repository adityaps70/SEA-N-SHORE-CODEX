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

  it('a plain purchase (owner 31 Dec): the ₹1 check only when it was created with a first charge date; older ones unchanged', () => {
    const plain = { ...yearly, startsAt: null, nextChargeAt: '2027-01-05T00:00:00.000Z' }
    expect(setupConfirmationLines({ checkout: plain, firstScheduledFor: null, firstPaidAt: null, firstChargeSent: true })).toEqual([
      'Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.',
      'Your UPI app shows an auto-pay limit of up to ₹999 per year. That’s the most that can ever be taken, not a charge.',
      'Your first real payment of ₹999 is taken on 5 Jan 2027.',
    ])
    // Created before the fix: no ₹1 check was asked for, and Cashfree's own date is told as before.
    expect(setupConfirmationLines({ checkout: plain, firstScheduledFor: null, firstPaidAt: null })).toEqual([
      'Your UPI app shows an auto-pay limit of up to ₹999 per year. That’s the most that can ever be taken, not a charge.',
      'Your first payment of ₹999 is taken on 5 Jan 2027.',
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
    expect(email.html).toContain('email-logo-white-on-navy.png')
    expect(email.html).toContain('>₹5</td>')
    expect(email.html).toContain('>8 Dec 2026</td>')
    expect(email.html).toContain('>₹10 per day</td>')
    expect(email.html).toContain('We only take ₹5 for the first 2 payments and email you before each one.')
    expect(email.html).toContain('href="https://seanshore.example/settings/billing"')
  })

  describe('an auto-pay free trial checkout (PR 3): worded as the start of the trial', () => {
    const trial: SetupConfirmationInput['checkout'] = {
      planCode: 'creator_pro', interval: 'month', amountMinor: 9900, chargeMode: 'auto', couponAmountMinor: null, couponPayments: null,
      startsAt: '2027-02-09T06:00:00.000Z', nextChargeAt: '2027-02-09T06:00:00.000Z', paymentMethod: 'upi',
      trialUntil: '2027-02-09T06:00:00.000Z', couponFreeUntil: null, createdAt: '2027-01-09T06:00:00.000Z',
    }

    it('free until the trial end, then the price on that date, the ₹1 check, how to pay nothing, the reminders', () => {
      const email = setupConfirmationEmail({ checkout: trial, firstScheduledFor: null, firstPaidAt: null, siteUrl: 'https://seanshore.example' })
      expect(email.subject).toBe('Your free trial of Creator Pro has started')
      expect(email.text).toBe([
        'Your free trial of Creator Pro has started, and auto-pay (monthly) is set up.',
        [
          '1. Free until 9 Feb 2027.',
          '2. Then ₹99 per month, taken automatically by auto-pay on 9 Feb 2027.',
          '3. Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.',
          '4. To pay nothing, turn off auto-renew by 7 Feb 2027 in Settings → Membership & billing. Pro stays on until 9 Feb 2027.',
          '5. We’ll email you 7 days and 3 days before the first payment.',
        ].join('\n'),
        'https://seanshore.example/settings/billing',
        'You get this email because you set up auto-pay for this plan on Sea N Shore.',
      ].join('\n\n'))
      expect(email.html).toContain('href="https://seanshore.example/settings/billing"')
    })

    it('a bank account mandate: no ₹1 check', () => {
      expect(setupConfirmationLines({ checkout: { ...trial, paymentMethod: 'enach' }, firstScheduledFor: null, firstPaidAt: null })).toEqual([
        'Free until 9 Feb 2027.',
        'Then ₹99 per month, taken automatically by auto-pay on 9 Feb 2027.',
        'To pay nothing, turn off auto-renew by 7 Feb 2027 in Settings → Membership & billing. Pro stays on until 9 Feb 2027.',
        'We’ll email you 7 days and 3 days before the first payment.',
      ])
    })

    it('an organization with a free-month coupon after the trial: free until the coupon’s end, the first payment then', () => {
      const coupon = {
        ...trial, planCode: 'organization_pro' as const, interval: 'year' as const, amountMinor: 999900,
        startsAt: '2027-03-09T06:00:00.000Z', nextChargeAt: '2027-03-09T06:00:00.000Z', couponFreeUntil: '2027-03-09T06:00:00.000Z',
      }
      expect(setupConfirmationLines({ checkout: coupon, firstScheduledFor: null, firstPaidAt: null })).toEqual([
        'Free until 9 Mar 2027: your free month, then your coupon’s free time.',
        'Then ₹9,999 per year, taken automatically by auto-pay on 9 Mar 2027.',
        'Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.',
        'To pay nothing, turn off auto-renew by 7 Mar 2027 in the organization’s Plan & billing. Pro stays on until 9 Mar 2027.',
        'We’ll email you 7 days and 3 days before the first payment.',
      ])
    })

    it('a 1–99% coupon: the discounted first payment, and the full price as the limit', () => {
      const discounted = { ...trial, chargeMode: 'merchant' as const, couponAmountMinor: 7900, couponPayments: 3 }
      expect(setupConfirmationLines({ checkout: discounted, firstScheduledFor: null, firstPaidAt: null })).toEqual([
        'Free until 9 Feb 2027.',
        'Then ₹79, your discounted price, taken automatically by auto-pay on 9 Feb 2027.',
        'Your UPI app shows up to ₹99 per month (the full price). We only take ₹79 for the first 3 payments and email you before each one.',
        'Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.',
        'To pay nothing, turn off auto-renew by 7 Feb 2027 in Settings → Membership & billing. Pro stays on until 9 Feb 2027.',
        'We’ll email you 7 days and 3 days before the first payment.',
      ])
    })

    it('a first payment already taken keeps today’s wording, in the past', () => {
      const email = setupConfirmationEmail({ checkout: trial, firstScheduledFor: null, firstPaidAt: '2027-02-09T06:30:00.000Z' })
      expect(email.subject).toBe('Creator Pro: auto-pay is set up')
      expect(email.text).toContain('Your first real payment of ₹99 was taken on 9 Feb 2027.')
    })

    it('a checkout that is not a trial keeps today’s wording', () => {
      const plain = { ...trial, trialUntil: null }
      expect(setupConfirmationEmail({ checkout: plain, firstScheduledFor: null, firstPaidAt: null }).subject).toBe('Creator Pro: auto-pay is set up')
      expect(setupConfirmationLines({ checkout: plain, firstScheduledFor: null, firstPaidAt: null })).toEqual([
        'Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.',
        'Your UPI app shows an auto-pay limit of up to ₹99 per month. That’s the most that can ever be taken, not a charge.',
        'Your first real payment of ₹99 is taken on 9 Feb 2027.',
      ])
    })
  })
})
