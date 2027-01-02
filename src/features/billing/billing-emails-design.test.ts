import { describe, expect, it } from 'vitest'
import { chargeNoticeEmail } from './charge-notice'
import { AUTHORIZATION_DONE_LINE } from './checkout-messages'
import { setupConfirmationEmail, setupConfirmationLines, type SetupConfirmationInput } from './setup-confirmation'
import { mandateTrialReminderCopy, oldTrialReminderHtml, trialSetupEmail, type MandateTrialReminderInput } from './trial-emails'

/** Owner (2 Jan 2027): the billing emails in the approved shared frame; the plain-text versions stay word for word. */
const SITE = 'https://seanshore.example'
const LOGO = `src="${SITE}/brand/email/email-logo-white-on-navy.png"`
const BILLING = `href="${SITE}/settings/billing"`

function framed(html: string) {
  expect(html).toMatch(/^<!doctype html>/)
  expect(html).toContain(LOGO)
  expect(html).toContain('alt="Sea N Shore"')
  expect(html).toContain('<meta name="color-scheme" content="light">')
  expect(html).not.toContain('<ol')
}

describe('"auto-pay is set up" (bill_setup)', () => {
  const plain: SetupConfirmationInput['checkout'] = {
    planCode: 'creator_pro', interval: 'month', amountMinor: 9900, chargeMode: 'auto', couponAmountMinor: null, couponPayments: null,
    startsAt: null, nextChargeAt: '2027-01-03T06:00:00.000Z', paymentMethod: 'card',
  }

  it('the plan, the first payment, its date and the limit in the table; the ₹1 check and the limit in a note', () => {
    const email = setupConfirmationEmail({ checkout: plain, firstScheduledFor: null, firstPaidAt: null, firstChargeSent: true, siteUrl: SITE })
    framed(email.html)
    expect(email.html).toContain('Your auto-pay for Creator Pro is set up</h1>')
    expect(email.html).toContain('>Creator Pro, monthly</td>')
    expect(email.html).toContain('>₹99</td>')
    expect(email.html).toContain('>3 Jan 2027</td>')
    expect(email.html).toContain('>₹99 per month</td>')
    expect(email.html).toContain('About the ₹1 and the limit')
    expect(email.html).toContain('Your card issuer shows an auto-pay limit of up to ₹99 per month.')
    expect(email.html).toContain('Your first payment of ₹99 is on 3 Jan 2027.')
    expect(email.html).toContain(BILLING)
    // The text version is unchanged.
    expect(email.text).toContain('3. Your first real payment of ₹99 is taken on 3 Jan 2027.')
  })

  it('no date yet: the first-payment line itself; a bank account: no ₹1 note title', () => {
    const email = setupConfirmationEmail({ checkout: { ...plain, nextChargeAt: null, paymentMethod: 'enach' }, firstScheduledFor: null, firstPaidAt: null, siteUrl: SITE })
    const last = setupConfirmationLines({ checkout: { ...plain, nextChargeAt: null, paymentMethod: 'enach' }, firstScheduledFor: null, firstPaidAt: null }).at(-1)!
    expect(email.html).toContain(last)
    expect(email.html).toContain('About the limit')
    expect(email.html).not.toContain('About the ₹1')
  })

  it('already taken: says when', () => {
    const email = setupConfirmationEmail({ checkout: plain, firstScheduledFor: null, firstPaidAt: '2027-01-03T06:00:00.000Z', siteUrl: SITE })
    expect(email.html).toContain('>Taken on</td>')
    expect(email.html).toContain('>3 Jan 2027</td>')
  })
})

describe('free trial started (bill_trial)', () => {
  const base = { planCode: 'creator_pro' as const, interval: 'month' as const, amountMinor: 9900, firstChargeAmountMinor: 9900, firstChargeOn: '2027-02-02T06:00:00.000Z' }

  it('free until, then, the first payment and the cancel-by date; the ₹1 check in a note', () => {
    const email = trialSetupEmail({ ...base, siteUrl: SITE }, AUTHORIZATION_DONE_LINE)
    framed(email.html)
    expect(email.html).toContain('Your free trial of Creator Pro has started</h1>')
    expect(email.html).toContain('>2 Feb 2027</td>')
    expect(email.html).toContain('>31 Jan 2027</td>')
    expect(email.html).toContain('>₹99 per month, by auto-pay</td>')
    expect(email.html).toContain('You can turn off auto-renew in Settings → Membership &amp; billing. Pro stays on until 2 Feb 2027.')
    expect(email.html).toContain('We’ll email you 7 days and 3 days before the first payment.')
    expect(email.html).toContain(AUTHORIZATION_DONE_LINE)
    expect(email.html).toContain('Free until 2 Feb 2027. Turn off auto-renew by 31 Jan 2027 to pay nothing.')
    expect(email.html).toContain(BILLING)
  })

  it('an organization, a bank account and a coupon’s free time', () => {
    const email = trialSetupEmail({ ...base, planCode: 'organization_pro', bankAccount: true, couponFreeTime: true, siteUrl: SITE }, AUTHORIZATION_DONE_LINE)
    expect(email.html).toContain('the organization’s Plan &amp; billing')
    expect(email.html).not.toContain(AUTHORIZATION_DONE_LINE)
    expect(email.html).toContain('your free month, then your coupon’s free time.')
  })
})

describe('trial reminders (bill_rem7) and older trials (bill_old)', () => {
  const member: MandateTrialReminderInput = {
    planCode: 'creator_pro', days: 7, now: new Date('2027-01-26T06:00:00.000Z'),
    trialStartedAt: '2027-01-02T06:00:00.000Z', trialEndsAt: '2027-02-02T06:00:00.000Z',
    firstCharge: { amountMinor: 9900, interval: 'month', on: '2027-02-02T06:00:00.000Z' }, siteUrl: SITE,
  }

  it('the amount and date in the table, how to pay nothing in a note', () => {
    const copy = mandateTrialReminderCopy(member)
    framed(copy.html)
    expect(copy.html).toContain('Your free month of Creator Pro ends on 2 Feb 2027</h1>')
    expect(copy.html).toContain('>₹99</td>')
    expect(copy.html).toContain('>2 Feb 2027, then every month until you cancel</td>')
    expect(copy.html).toContain('To pay nothing')
    expect(copy.html).toContain('Turn off auto-renew in Settings → Membership &amp; billing by 31 Jan 2027. Pro stays on until 2 Feb 2027.')
    expect(copy.html).toContain(BILLING)
  })

  it('past the cancel-by day: the late sentence, no cancel-by date', () => {
    const copy = mandateTrialReminderCopy({ ...member, days: 3, now: new Date('2027-02-01T06:00:00.000Z') })
    expect(copy.html).toContain('turning off auto-renew now may not stop it.')
    expect(copy.html).not.toContain('by 31 Jan 2027')
  })

  it('an older trial: choose a plan, and what happens if you do nothing', () => {
    const html = oldTrialReminderHtml({ planCode: 'organization_pro', daysLeft: 7, siteUrl: SITE })
    framed(html)
    expect(html).toContain('Your Organization Pro free trial ends in 7 days</h1>')
    expect(html).toContain('7 days left')
    expect(html).toContain('anything published with Organization Pro is locked, not deleted.')
    expect(html).toContain(`<a href="${SITE}/settings/billing" style="display:inline-block;`)
    expect(html).toContain('>Choose a plan</a>')
    expect(oldTrialReminderHtml({ planCode: 'creator_pro', daysLeft: 1, siteUrl: SITE })).toContain('free trial ends tomorrow</h1>')
  })
})

describe('the advance notice before a discounted charge (bill_charge)', () => {
  const monthly = { planCode: 'creator_pro' as const, interval: 'month' as const, amountMinor: 9900, chargeMode: 'merchant' as const, couponAmountMinor: 7900, couponPayments: 3, paidThroughAt: null }
  const on = new Date('2027-01-20T06:00:00.000Z')

  it('the plan, amount, date and discounted payment in the table', () => {
    const email = chargeNoticeEmail({ checkout: monthly, cycle: 1, scheduledFor: on, siteUrl: SITE })
    framed(email.html)
    expect(email.html).toContain('₹79 will be charged on 20 Jan 2027</h1>')
    expect(email.html).toContain('>Creator Pro, monthly</td>')
    expect(email.html).toContain('>1 of 3 (2 left after this one)</td>')
    expect(email.html).toContain('Upcoming payment')
    expect(email.html).toContain(BILLING)
  })

  it('the last discounted payment names the full price after it; a retry says it is the second attempt', () => {
    const last = chargeNoticeEmail({ checkout: monthly, cycle: 3, scheduledFor: on, siteUrl: SITE })
    expect(last.html).toContain('>3 of 3, your last one</td>')
    expect(last.html).toContain('>From 20 Feb 2027</td>')
    expect(last.html).toContain('>₹99 a month</td>')
    const retry = chargeNoticeEmail({ checkout: monthly, cycle: 1, scheduledFor: on, retry: true, siteUrl: SITE })
    expect(retry.html).toContain('Second attempt')
    expect(retry.html).toContain('This is the second and last automatic attempt for this payment.')
  })
})
