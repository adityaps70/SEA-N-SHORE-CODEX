import { describe, expect, it } from 'vitest'
import { AUTHORIZATION_DONE_LINE } from './checkout-messages'
import { mandateTrialReminderCopy, trialCancelByDate, trialIsMonthLong, trialSetupEmail, trialSetupLines, type MandateTrialReminderInput } from './trial-emails'

/** Auto-pay free trials, PR 3 (owner 13 Dec: 7 and 3 days, the cancel-by date): the reminder and "trial started" words, against the Terms the owner approved. */
const SITE = 'https://seanshore.example'
const FIRST_CHARGE = '2027-02-09T06:00:00.000Z'
const WEEK_BEFORE = new Date('2027-02-02T06:00:00.000Z')
// Owner (13 Dec): the second reminder is 3 days before the first payment; the cancel-by date is 2 days before it.
const THREE_DAYS_BEFORE = new Date('2027-02-06T06:00:00.000Z')
const member: MandateTrialReminderInput = {
  planCode: 'creator_pro',
  days: 7,
  now: WEEK_BEFORE,
  trialStartedAt: '2027-01-09T06:00:00.000Z',
  trialEndsAt: FIRST_CHARGE,
  firstCharge: { amountMinor: 9900, interval: 'month', on: FIRST_CHARGE },
  siteUrl: SITE,
}

describe('auto-pay trial reminders (7 days and 3 days before the first payment, with the cancel-by date)', () => {
  it('the cancel-by date is 2 India days before the first payment, a coupon’s later one too', () => {
    expect(trialCancelByDate(FIRST_CHARGE)).toBe('7 Feb 2027')
    // 9 Feb 2027, 00:15 IST: still 7 Feb.
    expect(trialCancelByDate('2027-02-08T18:45:00.000Z')).toBe('7 Feb 2027')
    expect(trialCancelByDate('2027-03-09T06:00:00.000Z')).toBe('7 Mar 2027')
  })

  it('a member, 7 days before, monthly', () => {
    const copy = mandateTrialReminderCopy(member)
    expect(copy.subject).toBe('Your free trial ends on 9 Feb 2027')
    expect(copy.text).toBe([
      'Your free month of Creator Pro ends on 9 Feb 2027. ₹99 will be taken automatically by auto-pay on 9 Feb 2027, and then every month until you cancel. To pay nothing, turn off auto-renew in Settings → Membership & billing by 7 Feb 2027. Pro stays on until 9 Feb 2027.',
      'https://seanshore.example/settings/billing',
      'You get this email because your Sea N Shore account has a free trial with auto-pay.',
    ].join('\n\n'))
    expect(copy.notification).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹99 will be taken automatically by auto-pay on 9 Feb 2027. To pay nothing, turn off auto-renew by 7 Feb 2027.')
    expect(copy.html).toContain('Your free month of Creator Pro ends on 9 Feb 2027</h1>')
    expect(copy.html).toContain('href="https://seanshore.example/settings/billing"')
    expect(`${copy.subject} ${copy.text} ${copy.notification}`).not.toContain('!')
  })

  it('a member, 3 days before: the same date wording, no "tomorrow" or "today"', () => {
    const copy = mandateTrialReminderCopy({ ...member, days: 3, now: THREE_DAYS_BEFORE })
    expect(copy.subject).toBe('Your free trial ends on 9 Feb 2027')
    expect(copy.text.split('\n\n')[0]).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹99 will be taken automatically by auto-pay on 9 Feb 2027, and then every month until you cancel. To pay nothing, turn off auto-renew in Settings → Membership & billing by 7 Feb 2027. Pro stays on until 9 Feb 2027.')
    expect(copy.notification).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹99 will be taken automatically by auto-pay on 9 Feb 2027. To pay nothing, turn off auto-renew by 7 Feb 2027.')
    expect(`${copy.subject} ${copy.text} ${copy.notification}`).not.toMatch(/tomorrow|today|before 9 Feb/)
  })

  it('still gives the cancel-by date on the cancel-by day itself (7 Feb, 23:00 IST)', () => {
    const copy = mandateTrialReminderCopy({ ...member, days: 3, now: new Date('2027-02-07T17:30:00.000Z') })
    expect(copy.text).toContain('To pay nothing, turn off auto-renew in Settings → Membership & billing by 7 Feb 2027. Pro stays on until 9 Feb 2027.')
  })

  it('sent late, after the cancel-by day: the first payment may already be at the bank', () => {
    const copy = mandateTrialReminderCopy({ ...member, days: 3, now: new Date('2027-02-07T18:30:00.000Z') })
    expect(copy.subject).toBe('Your free trial ends on 9 Feb 2027')
    expect(copy.text.split('\n\n')[0]).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹99 will be taken automatically by auto-pay on 9 Feb 2027, and then every month until you cancel. The first payment may already have been sent to your bank, so turning off auto-renew now may not stop it.')
    expect(copy.notification).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹99 will be taken automatically by auto-pay on 9 Feb 2027. The first payment may already have been sent to your bank, so turning off auto-renew now may not stop it.')
    expect(copy.text).not.toContain('To pay nothing')
  })

  it('an organization, 7 days and 3 days before, yearly', () => {
    const organization = { ...member, planCode: 'organization_pro' as const, firstCharge: { amountMinor: 999900, interval: 'year' as const, on: FIRST_CHARGE } }
    const week = mandateTrialReminderCopy(organization)
    expect(week.subject).toBe('Your free trial ends on 9 Feb 2027')
    expect(week.text).toBe([
      'Your free month of Organization Pro ends on 9 Feb 2027. ₹9,999 will be taken automatically by auto-pay on 9 Feb 2027, and then every year until you cancel. To pay nothing, turn off auto-renew in the organization’s Plan & billing by 7 Feb 2027. Pro stays on until 9 Feb 2027.',
      'https://seanshore.example/settings/billing',
      'You get this email because an organization you manage on Sea N Shore has a free trial with auto-pay.',
    ].join('\n\n'))
    const three = mandateTrialReminderCopy({ ...organization, days: 3, now: THREE_DAYS_BEFORE })
    expect(three.subject).toBe('Your free trial ends on 9 Feb 2027')
    expect(three.text.split('\n\n')[0]).toBe('Your free month of Organization Pro ends on 9 Feb 2027. ₹9,999 will be taken automatically by auto-pay on 9 Feb 2027, and then every year until you cancel. To pay nothing, turn off auto-renew in the organization’s Plan & billing by 7 Feb 2027. Pro stays on until 9 Feb 2027.')
    expect(three.notification).toBe('Your free month of Organization Pro ends on 9 Feb 2027. ₹9,999 will be taken automatically by auto-pay on 9 Feb 2027. To pay nothing, turn off auto-renew by 7 Feb 2027.')
    const late = mandateTrialReminderCopy({ ...organization, days: 3, now: new Date('2027-02-08T06:00:00.000Z') })
    expect(late.text.split('\n\n')[0]).toBe('Your free month of Organization Pro ends on 9 Feb 2027. ₹9,999 will be taken automatically by auto-pay on 9 Feb 2027, and then every year until you cancel. The first payment may already have been sent to your bank, so turning off auto-renew now may not stop it.')
  })

  it('half-yearly says every 6 months', () => {
    const copy = mandateTrialReminderCopy({ ...member, planCode: 'organization_pro', firstCharge: { amountMinor: 549900, interval: 'half_year', on: FIRST_CHARGE } })
    expect(copy.text).toContain('₹5,499 will be taken automatically by auto-pay on 9 Feb 2027, and then every 6 months until you cancel.')
  })

  it('with a free-month coupon after the trial: the free time ends on the first payment date, and the cancel-by date counts from it', () => {
    const coupon = { ...member, firstCharge: { amountMinor: 9900, interval: 'month' as const, on: '2027-03-09T06:00:00.000Z', couponFreeTime: true } }
    const week = mandateTrialReminderCopy({ ...coupon, now: new Date('2027-03-02T06:00:00.000Z') })
    expect(week.subject).toBe('Your free time ends on 9 Mar 2027')
    expect(week.text.split('\n\n')[0]).toBe('Your free time on Creator Pro ends on 9 Mar 2027. ₹99 will be taken automatically by auto-pay on 9 Mar 2027, and then every month until you cancel. To pay nothing, turn off auto-renew in Settings → Membership & billing by 7 Mar 2027. Pro stays on until 9 Mar 2027.')
    expect(week.notification).toBe('Your free time on Creator Pro ends on 9 Mar 2027. ₹99 will be taken automatically by auto-pay on 9 Mar 2027. To pay nothing, turn off auto-renew by 7 Mar 2027.')
    const three = mandateTrialReminderCopy({ ...coupon, days: 3, now: new Date('2027-03-06T06:00:00.000Z') })
    expect(three.subject).toBe('Your free time ends on 9 Mar 2027')
    expect(three.text.split('\n\n')[0]).toBe('Your free time on Creator Pro ends on 9 Mar 2027. ₹99 will be taken automatically by auto-pay on 9 Mar 2027, and then every month until you cancel. To pay nothing, turn off auto-renew in Settings → Membership & billing by 7 Mar 2027. Pro stays on until 9 Mar 2027.')
    // On 8 Feb (past the trial end's own cancel-by day) the coupon's payment can still be stopped.
    expect(mandateTrialReminderCopy({ ...coupon, now: new Date('2027-02-08T06:00:00.000Z') }).text).toContain('by 7 Mar 2027. Pro stays on until 9 Mar 2027.')
  })

  it('a 1–99% coupon: the discounted first payment, and that we email before each payment', () => {
    const copy = mandateTrialReminderCopy({ ...member, firstCharge: { amountMinor: 7900, interval: 'month', on: FIRST_CHARGE, discounted: true } })
    expect(copy.text.split('\n\n')[0]).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹79, your discounted price, will be taken automatically by auto-pay on 9 Feb 2027, and then a payment every month until you cancel. We email you before each payment. To pay nothing, turn off auto-renew in Settings → Membership & billing by 7 Feb 2027. Pro stays on until 9 Feb 2027.')
    expect(copy.notification).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹79 will be taken automatically by auto-pay on 9 Feb 2027. To pay nothing, turn off auto-renew by 7 Feb 2027.')
    const late = mandateTrialReminderCopy({ ...member, days: 3, now: new Date('2027-02-08T06:00:00.000Z'), firstCharge: { amountMinor: 7900, interval: 'month', on: FIRST_CHARGE, discounted: true } })
    expect(late.text.split('\n\n')[0]).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹79, your discounted price, will be taken automatically by auto-pay on 9 Feb 2027, and then a payment every month until you cancel. We email you before each payment. The first payment may already have been sent to your bank, so turning off auto-renew now may not stop it.')
  })

  it('an early-access test trial shorter than a month is "your free trial", not "your free month"', () => {
    expect(trialIsMonthLong('2027-01-09T06:00:00.000Z', '2027-02-09T06:00:00.000Z')).toBe(true)
    expect(trialIsMonthLong('2026-12-10T06:00:00.000Z', '2026-12-15T06:00:00.000Z')).toBe(false)
    const copy = mandateTrialReminderCopy({ ...member, trialStartedAt: '2027-02-04T06:00:00.000Z' })
    expect(copy.text).toMatch(/^Your free trial of Creator Pro ends on 9 Feb 2027\. /)
  })
})

describe('the "auto-pay is set up" email of a trial checkout: the trial has started', () => {
  const base = { planCode: 'creator_pro' as const, interval: 'month' as const, amountMinor: 9900, firstChargeAmountMinor: 9900, firstChargeOn: FIRST_CHARGE }

  it('UPI or card: free until, then the price on that date, the ₹1 check, how to pay nothing, and the two reminders', () => {
    expect(trialSetupLines(base, AUTHORIZATION_DONE_LINE)).toEqual([
      'Free until 9 Feb 2027.',
      'Then ₹99 per month, taken automatically by auto-pay on 9 Feb 2027.',
      'Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.',
      'To pay nothing, turn off auto-renew by 7 Feb 2027 in Settings → Membership & billing. Pro stays on until 9 Feb 2027.',
      'We’ll email you 7 days and 3 days before the first payment.',
    ])
    const email = trialSetupEmail({ ...base, siteUrl: SITE }, AUTHORIZATION_DONE_LINE)
    expect(email.subject).toBe('Your free trial of Creator Pro has started')
    expect(email.text.split('\n\n')).toEqual([
      'Your free trial of Creator Pro has started, and auto-pay (monthly) is set up.',
      expect.stringMatching(/^1\. Free until 9 Feb 2027\.\n2\. Then ₹99 per month/),
      'https://seanshore.example/settings/billing',
      'You get this email because you set up auto-pay for this plan on Sea N Shore.',
    ])
    expect(email.html).toContain('>Free until</td>')
    expect(email.html).toContain('>9 Feb 2027</td>')
    expect(email.html).toContain('>7 Feb 2027</td>')
    expect(email.html).toContain('>₹99 per month, by auto-pay</td>')
  })

  it('a bank account: no ₹1 check', () => {
    expect(trialSetupLines({ ...base, bankAccount: true }, AUTHORIZATION_DONE_LINE)).not.toContain(AUTHORIZATION_DONE_LINE)
  })

  it('an organization, yearly', () => {
    expect(trialSetupLines({ ...base, planCode: 'organization_pro', interval: 'year', amountMinor: 999900, firstChargeAmountMinor: 999900 }, AUTHORIZATION_DONE_LINE)).toEqual([
      'Free until 9 Feb 2027.',
      'Then ₹9,999 per year, taken automatically by auto-pay on 9 Feb 2027.',
      'Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.',
      'To pay nothing, turn off auto-renew by 7 Feb 2027 in the organization’s Plan & billing. Pro stays on until 9 Feb 2027.',
      'We’ll email you 7 days and 3 days before the first payment.',
    ])
  })

  it('with a free-month coupon after the trial: free until the coupon’s end, both told, cancel-by counted from it', () => {
    const lines = trialSetupLines({ ...base, firstChargeOn: '2027-03-09T06:00:00.000Z', couponFreeTime: true }, AUTHORIZATION_DONE_LINE)
    expect(lines.slice(0, 2)).toEqual([
      'Free until 9 Mar 2027: your free month, then your coupon’s free time.',
      'Then ₹99 per month, taken automatically by auto-pay on 9 Mar 2027.',
    ])
    expect(lines.slice(-2)).toEqual([
      'To pay nothing, turn off auto-renew by 7 Mar 2027 in Settings → Membership & billing. Pro stays on until 9 Mar 2027.',
      'We’ll email you 7 days and 3 days before the first payment.',
    ])
  })
})
