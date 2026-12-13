import { describe, expect, it } from 'vitest'
import { AUTHORIZATION_DONE_LINE } from './checkout-messages'
import { mandateTrialReminderCopy, trialIsMonthLong, trialSetupEmail, trialSetupLines, type MandateTrialReminderInput } from './trial-emails'

/** Auto-pay free trials, PR 3: the reminder and "trial started" words, against the Terms the owner approved. */
const SITE = 'https://seanshore.example'
const FIRST_CHARGE = '2027-02-09T06:00:00.000Z'
const WEEK_BEFORE = new Date('2027-02-02T06:00:00.000Z')
const DAY_BEFORE = new Date('2027-02-08T06:00:00.000Z')
const member: MandateTrialReminderInput = {
  planCode: 'creator_pro',
  days: 7,
  now: WEEK_BEFORE,
  trialStartedAt: '2027-01-09T06:00:00.000Z',
  trialEndsAt: FIRST_CHARGE,
  firstCharge: { amountMinor: 9900, interval: 'month', on: FIRST_CHARGE },
  siteUrl: SITE,
}

describe('auto-pay trial reminders (7 days and 1 day before the first payment)', () => {
  it('a member, 7 days before, monthly', () => {
    const copy = mandateTrialReminderCopy(member)
    expect(copy.subject).toBe('Your free trial ends on 9 Feb 2027')
    expect(copy.text).toBe([
      'Your free month of Creator Pro ends on 9 Feb 2027. ₹99 will be taken automatically by auto-pay on 9 Feb 2027, and then every month until you cancel. To pay nothing, turn off auto-renew in Settings → Membership & billing before 9 Feb 2027. Pro stays on until then.',
      'https://seanshore.example/settings/billing',
      'You get this email because your Sea N Shore account has a free trial with auto-pay.',
    ].join('\n\n'))
    expect(copy.notification).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹99 will be taken automatically by auto-pay on 9 Feb 2027. To pay nothing, turn off auto-renew before then.')
    expect(copy.html).toContain('Your free month of Creator Pro ends on 9 Feb 2027.')
    expect(copy.html).toContain('href="https://seanshore.example/settings/billing"')
    expect(`${copy.subject} ${copy.text} ${copy.notification}`).not.toContain('!')
  })

  it('a member, 1 day before: "tomorrow", with the date', () => {
    const copy = mandateTrialReminderCopy({ ...member, days: 1, now: DAY_BEFORE })
    expect(copy.subject).toBe('Your free trial ends tomorrow, 9 Feb 2027')
    expect(copy.text.split('\n\n')[0]).toBe('Your free month of Creator Pro ends tomorrow, 9 Feb 2027. ₹99 will be taken automatically by auto-pay tomorrow, and then every month until you cancel. To pay nothing, turn off auto-renew in Settings → Membership & billing before 9 Feb 2027. Pro stays on until then.')
    expect(copy.notification).toBe('Your free month of Creator Pro ends tomorrow, 9 Feb 2027. ₹99 will be taken automatically by auto-pay tomorrow. To pay nothing, turn off auto-renew before then.')
  })

  it('the 1-day reminder sent late on the day itself says "today", never a wrong "tomorrow"', () => {
    const copy = mandateTrialReminderCopy({ ...member, days: 1, now: new Date('2027-02-09T01:00:00.000Z') })
    expect(copy.subject).toBe('Your free trial ends today, 9 Feb 2027')
    expect(copy.text).toContain('₹99 will be taken automatically by auto-pay today, and then every month')
  })

  it('an organization, 7 days and 1 day before, yearly', () => {
    const organization = { ...member, planCode: 'organization_pro' as const, firstCharge: { amountMinor: 999900, interval: 'year' as const, on: FIRST_CHARGE } }
    const week = mandateTrialReminderCopy(organization)
    expect(week.subject).toBe('Your free trial ends on 9 Feb 2027')
    expect(week.text).toBe([
      'Your free month of Organization Pro ends on 9 Feb 2027. ₹9,999 will be taken automatically by auto-pay on 9 Feb 2027, and then every year until you cancel. To pay nothing, turn off auto-renew in the organization’s Plan & billing before 9 Feb 2027. Pro stays on until then.',
      'https://seanshore.example/settings/billing',
      'You get this email because an organization you manage on Sea N Shore has a free trial with auto-pay.',
    ].join('\n\n'))
    const day = mandateTrialReminderCopy({ ...organization, days: 1, now: DAY_BEFORE })
    expect(day.subject).toBe('Your free trial ends tomorrow, 9 Feb 2027')
    expect(day.text.split('\n\n')[0]).toBe('Your free month of Organization Pro ends tomorrow, 9 Feb 2027. ₹9,999 will be taken automatically by auto-pay tomorrow, and then every year until you cancel. To pay nothing, turn off auto-renew in the organization’s Plan & billing before 9 Feb 2027. Pro stays on until then.')
    expect(day.notification).toBe('Your free month of Organization Pro ends tomorrow, 9 Feb 2027. ₹9,999 will be taken automatically by auto-pay tomorrow. To pay nothing, turn off auto-renew before then.')
  })

  it('half-yearly says every 6 months', () => {
    const copy = mandateTrialReminderCopy({ ...member, planCode: 'organization_pro', firstCharge: { amountMinor: 549900, interval: 'half_year', on: FIRST_CHARGE } })
    expect(copy.text).toContain('₹5,499 will be taken automatically by auto-pay on 9 Feb 2027, and then every 6 months until you cancel.')
  })

  it('with a free-month coupon after the trial: the free time ends on the first payment date', () => {
    const coupon = { ...member, firstCharge: { amountMinor: 9900, interval: 'month' as const, on: '2027-03-09T06:00:00.000Z', couponFreeTime: true } }
    const week = mandateTrialReminderCopy({ ...coupon, now: new Date('2027-03-02T06:00:00.000Z') })
    expect(week.subject).toBe('Your free time ends on 9 Mar 2027')
    expect(week.text.split('\n\n')[0]).toBe('Your free time on Creator Pro ends on 9 Mar 2027. ₹99 will be taken automatically by auto-pay on 9 Mar 2027, and then every month until you cancel. To pay nothing, turn off auto-renew in Settings → Membership & billing before 9 Mar 2027. Pro stays on until then.')
    expect(week.notification).toBe('Your free time on Creator Pro ends on 9 Mar 2027. ₹99 will be taken automatically by auto-pay on 9 Mar 2027. To pay nothing, turn off auto-renew before then.')
    const day = mandateTrialReminderCopy({ ...coupon, days: 1, now: new Date('2027-03-08T06:00:00.000Z') })
    expect(day.subject).toBe('Your free time ends tomorrow, 9 Mar 2027')
    expect(day.text.split('\n\n')[0]).toBe('Your free time on Creator Pro ends tomorrow, 9 Mar 2027. ₹99 will be taken automatically by auto-pay tomorrow, and then every month until you cancel. To pay nothing, turn off auto-renew in Settings → Membership & billing before 9 Mar 2027. Pro stays on until then.')
  })

  it('a 1–99% coupon: the discounted first payment, and that we email before each payment', () => {
    const copy = mandateTrialReminderCopy({ ...member, firstCharge: { amountMinor: 7900, interval: 'month', on: FIRST_CHARGE, discounted: true } })
    expect(copy.text.split('\n\n')[0]).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹79, your discounted price, will be taken automatically by auto-pay on 9 Feb 2027, and then a payment every month until you cancel. We email you before each payment. To pay nothing, turn off auto-renew in Settings → Membership & billing before 9 Feb 2027. Pro stays on until then.')
    expect(copy.notification).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹79 will be taken automatically by auto-pay on 9 Feb 2027. To pay nothing, turn off auto-renew before then.')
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
      'To pay nothing, turn off auto-renew before 9 Feb 2027 in Settings → Membership & billing. Pro stays on until then.',
      'We’ll email you 7 days and 1 day before the first payment.',
    ])
    const email = trialSetupEmail({ ...base, siteUrl: SITE }, AUTHORIZATION_DONE_LINE)
    expect(email.subject).toBe('Your free trial of Creator Pro has started')
    expect(email.text.split('\n\n')).toEqual([
      'Your free trial of Creator Pro has started, and auto-pay (monthly) is set up.',
      expect.stringMatching(/^1\. Free until 9 Feb 2027\.\n2\. Then ₹99 per month/),
      'https://seanshore.example/settings/billing',
      'You get this email because you set up auto-pay for this plan on Sea N Shore.',
    ])
    expect(email.html).toContain('<ol style=')
  })

  it('a bank account: no ₹1 check', () => {
    expect(trialSetupLines({ ...base, bankAccount: true }, AUTHORIZATION_DONE_LINE)).not.toContain(AUTHORIZATION_DONE_LINE)
  })

  it('an organization, yearly', () => {
    expect(trialSetupLines({ ...base, planCode: 'organization_pro', interval: 'year', amountMinor: 999900, firstChargeAmountMinor: 999900 }, AUTHORIZATION_DONE_LINE)).toEqual([
      'Free until 9 Feb 2027.',
      'Then ₹9,999 per year, taken automatically by auto-pay on 9 Feb 2027.',
      'Cashfree took ₹1 to check your auto-pay. It’s refunded in 3–5 working days.',
      'To pay nothing, turn off auto-renew before 9 Feb 2027 in the organization’s Plan & billing. Pro stays on until then.',
      'We’ll email you 7 days and 1 day before the first payment.',
    ])
  })

  it('with a free-month coupon after the trial: free until the coupon’s end, both told', () => {
    expect(trialSetupLines({ ...base, firstChargeOn: '2027-03-09T06:00:00.000Z', couponFreeTime: true }, AUTHORIZATION_DONE_LINE).slice(0, 2)).toEqual([
      'Free until 9 Mar 2027: your free month, then your coupon’s free time.',
      'Then ₹99 per month, taken automatically by auto-pay on 9 Mar 2027.',
    ])
  })
})
