import { describe, expect, it } from 'vitest'
import {
  cancelledMandateTrialLine,
  mandateTrialButtonLabel,
  mandateTrialCheckoutLine,
  outsideIndiaTrialNote,
  runningMandateTrialLines,
  TRIAL_CANCEL_NOTICE_TEXT,
  trialReminderDaysText,
} from './trial-copy'
import { MANDATE_TRIAL_REMINDER_DAYS, TRIAL_REMINDER_DAYS } from './plans'

describe('trial-copy (auto-pay trials, PR 4)', () => {
  it('words the reminder days from MANDATE_TRIAL_REMINDER_DAYS (owner 13 Dec: 7 and 3), so moving one changes every sentence', () => {
    expect(MANDATE_TRIAL_REMINDER_DAYS).toEqual([7, 3])
    expect(trialReminderDaysText()).toBe('7 days and 3 days')
    // The no-payment trials keep their terms: 7 days and 1 day.
    expect(TRIAL_REMINDER_DAYS).toEqual([7, 1])
    expect(trialReminderDaysText(TRIAL_REMINDER_DAYS)).toBe('7 days and 1 day')
    expect(trialReminderDaysText([7, 3])).toBe('7 days and 3 days')
    expect(trialReminderDaysText([14, 7, 1])).toBe('14 days, 7 days and 1 day')
    expect(TRIAL_CANCEL_NOTICE_TEXT).toBe('at least 2 days before')
  })

  it('words the checkout, the running trial and turning it off', () => {
    expect(mandateTrialButtonLabel(null)).toBe('Start your 1-month free trial')
    expect(mandateTrialButtonLabel(10)).toBe('Start your 10-day free trial')
    expect(mandateTrialCheckoutLine({ freeUntil: '9 Feb 2027', price: '₹99 per month', cancelBy: '7 Feb 2027' }))
      .toBe('Free until 9 Feb 2027. Then ₹99 per month, taken automatically. Turn off auto-renew by 7 Feb 2027 and you pay nothing.')
    expect(runningMandateTrialLines({ trialEndsOn: '9 Feb 2027', price: '₹99 per month', firstChargeOn: '9 Feb 2027', cancelBy: '7 Feb 2027' }))
      .toEqual(['Free trial until 9 Feb 2027. Then ₹99 per month, taken automatically on 9 Feb 2027.', 'To pay nothing, turn off auto-renew by 7 Feb 2027.'])
    expect(cancelledMandateTrialLine({ firstChargeOn: '9 Feb 2027', lateCancel: false })).toBe('Auto-renew is off. You won’t be charged. Pro stays on until 9 Feb 2027.')
    expect(cancelledMandateTrialLine({ firstChargeOn: '9 Feb 2027', lateCancel: true }))
      .toBe('Auto-renew is off. The first payment on 9 Feb 2027 may still be taken, because it was already sent to your bank. Pro stays on until 9 Feb 2027.')
    expect(outsideIndiaTrialNote('creator_pro')).toBe('Free trials are open to members who live in India or hold Indian nationality, and to organizations based in India.')
    expect(outsideIndiaTrialNote('organization_pro')).toBe('Free trials are open to organizations based in India.')
  })
})
