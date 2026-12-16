import { describe, expect, it } from 'vitest'
import { SITE_SETTING_DEFAULTS } from '@/features/site-settings/schemas'
import { addDays, MANDATE_TRIALS_FROM, trialEndsAt } from './plans'
import { applyCancellation, applyMandatePayment, applyMandateUpdate } from './subscription-ledger'
import {
  closeTrialRecord, dueTrialReminders, endTrial, extendTrial, isEarlyAccessSubject, startTrial, TrialManagedByMandateError,
  TrialNotAvailableError, trialEligibility, trialOffer, trialReminderCopy,
  reminderSentPatch, trialReminderDedupeKey, trialReminderWindows,
} from './trials'
import { createMemoryBillingStore, testPrice } from './testing/memory-billing-store'

const profileId = '33333333-3333-4333-8333-333333333333'
const companyId = '55555555-5555-4555-8555-555555555555'
const member = { kind: 'profile' as const, profileId }
const organization = { kind: 'company' as const, companyId }
const NOW = new Date('2026-10-01T06:00:00.000Z')
const actor = { type: 'member' as const, profileId }

describe('free trials', () => {
  it('starts Creator Pro for 3 months and Organization Pro for 2 months with no payment details', async () => {
    const memory = createMemoryBillingStore(() => NOW)
    const personal = await startTrial(memory.store, { subject: member, actor, now: NOW })
    expect(personal.access).toMatchObject({ planCode: 'creator_pro', status: 'trialing', billingProvider: 'trial', periodEndsAt: '2027-01-01T06:00:00.000Z' })
    expect(personal.trial.endsAt).toBe(trialEndsAt(NOW, 'creator_pro').toISOString())

    const company = await startTrial(memory.store, { subject: organization, actor, now: NOW })
    expect(company.access).toMatchObject({ planCode: 'organization_pro', status: 'trialing', periodEndsAt: '2026-12-01T06:00:00.000Z' })
    expect(await memory.store.getCurrentAccess(member, NOW)).toMatchObject({ status: 'trialing' })
    expect(memory.audits.map((entry) => entry.action)).toEqual(['trial_started', 'trial_started'])
  })

  it('allows one trial per member and per organization, ever — even after it ended', async () => {
    const memory = createMemoryBillingStore(() => NOW)
    await startTrial(memory.store, { subject: member, actor, now: NOW })
    await expect(startTrial(memory.store, { subject: member, actor, now: NOW })).rejects.toMatchObject({ code: 'already_used' })

    const afterTrial = addDays(NOW, 120)
    expect(await memory.store.expireLapsedAccess(member, afterTrial)).toHaveLength(1)
    await expect(startTrial(memory.store, { subject: member, actor, now: afterTrial })).rejects.toBeInstanceOf(TrialNotAvailableError)
    expect(trialEligibility({ trial: await memory.store.getTrial(member), currentAccess: null })).toEqual({ eligible: false, reason: 'already_used' })
  })

  it('refuses a trial while a paid plan is current', async () => {
    const memory = createMemoryBillingStore(() => NOW)
    await memory.store.insertAccess({
      subject: member, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree', providerSubscriptionId: 'snss_x',
      periodStartedAt: NOW.toISOString(), periodEndsAt: addDays(NOW, 30).toISOString(), cancelAtPeriodEnd: false,
    })
    await expect(startTrial(memory.store, { subject: member, actor, now: NOW })).rejects.toMatchObject({ code: 'plan_current' })
    expect(trialEligibility({ trial: null, currentAccess: null })).toEqual({ eligible: true, reason: null })
  })

  it('returns the account to the free plan when the trial ends, without deleting anything', async () => {
    const memory = createMemoryBillingStore(() => NOW)
    const { trial } = await startTrial(memory.store, { subject: member, actor, now: NOW })
    const lastDay = addDays(new Date(trial.endsAt), -1)
    expect(await memory.store.getCurrentAccess(member, lastDay)).not.toBeNull()
    const ended = new Date(trial.endsAt)
    expect(await memory.store.getCurrentAccess(member, ended)).toBeNull()
    expect(await memory.store.expireLapsedAccess(member, ended)).toMatchObject([{ status: 'expired', billingProvider: 'trial' }])
    const closed = await closeTrialRecord(memory.store, trial, ended)
    expect(closed).toMatchObject({ endedReason: 'expired', endedAt: ended.toISOString() })
    // The trial record is kept: it is what makes a second trial impossible.
    expect(await memory.store.getTrial(member)).toMatchObject({ id: trial.id })
  })

  it('records a trial as converted when a paid plan took over before it ended', async () => {
    const memory = createMemoryBillingStore(() => NOW)
    const { trial, access } = await startTrial(memory.store, { subject: member, actor, now: NOW })
    await memory.store.updateAccess(access.id, { status: 'active', billingProvider: 'cashfree', providerSubscriptionId: 'snss_new', periodEndsAt: addDays(new Date(trial.endsAt), 33).toISOString() })
    const closed = await closeTrialRecord(memory.store, trial, addDays(new Date(trial.endsAt), 1))
    expect(closed.endedReason).toBe('converted')
    expect(await closeTrialRecord(memory.store, trial, NOW)).toMatchObject({ endedAt: null })
  })

  it('lets an admin extend or end a running trial, and nothing else', async () => {
    const memory = createMemoryBillingStore(() => NOW)
    const admin = { type: 'admin' as const, profileId: '99999999-9999-4999-8999-999999999999' }
    const { trial } = await startTrial(memory.store, { subject: organization, actor, now: NOW })
    const extended = await extendTrial(memory.store, { trialId: trial.id, endsAt: new Date('2026-12-15T06:00:00.000Z'), actor: admin, now: NOW })
    expect(extended.trial).toMatchObject({ endsAt: '2026-12-15T06:00:00.000Z', extendedBy: admin.profileId })
    expect(extended.access.periodEndsAt).toBe('2026-12-15T06:00:00.000Z')

    const ended = await endTrial(memory.store, { trialId: trial.id, actor: admin, now: addDays(NOW, 3) })
    expect(ended.trial).toMatchObject({ endedReason: 'admin_ended' })
    expect(ended.access).toMatchObject({ status: 'expired', periodEndsAt: addDays(NOW, 3).toISOString() })
    expect(await memory.store.getCurrentAccess(organization, addDays(NOW, 3))).toBeNull()
    await expect(endTrial(memory.store, { trialId: trial.id, actor: admin, now: addDays(NOW, 4) })).rejects.toThrow('trial_not_running')
  })

  it('reminds 7 days and 1 day before the end, once each', async () => {
    const memory = createMemoryBillingStore(() => NOW)
    const { trial } = await startTrial(memory.store, { subject: member, actor, now: NOW })
    const endsAt = new Date(trial.endsAt)
    expect(dueTrialReminders(trial, NOW)).toEqual([])
    const weekBefore = addDays(endsAt, -7)
    expect(dueTrialReminders(trial, weekBefore)).toMatchObject([{ days: 7, daysLeft: 7 }])
    const sent7 = await memory.store.updateTrial(trial.id, { reminder7dSentAt: weekBefore.toISOString() })
    expect(dueTrialReminders(sent7, addDays(endsAt, -6))).toEqual([])
    // Old trials keep their terms (owner 13 Dec): no 3-day reminder, still the 1-day one.
    expect(dueTrialReminders(sent7, addDays(endsAt, -3))).toEqual([])
    expect(dueTrialReminders(sent7, addDays(endsAt, -2))).toEqual([])
    expect(dueTrialReminders(sent7, addDays(endsAt, -1))).toMatchObject([{ days: 1, daysLeft: 1 }])
    const sent1 = await memory.store.updateTrial(trial.id, { reminder1dSentAt: addDays(endsAt, -1).toISOString() })
    expect(dueTrialReminders(sent1, addDays(endsAt, -0.5))).toEqual([])
    expect(dueTrialReminders(sent1, addDays(endsAt, 1))).toEqual([])
    const copy = trialReminderCopy(trial, { days: 1, daysLeft: 1 })
    expect(copy.subject).toBe('Your Creator Pro free trial ends tomorrow')
    expect(copy.dedupeKey).toBe(`plan_trial_ending:1d:${trial.id}`)
    expect(copy.text).toContain('first payment is only taken on the day the trial ends')
  })
})

describe('which trial is offered: auto-pay trials from 1 January 2027 (owner 10 Dec)', () => {
  const settings = SITE_SETTING_DEFAULTS.plan_trials_2027
  const offer = (input: Partial<Parameters<typeof trialOffer>[0]> & { now: Date }) => trialOffer({
    subject: member, settings, outsideIndia: false, trial: null, currentAccess: null, ...input,
  })
  // 31 Dec 2026 23:59 IST and 1 Jan 2027 00:00 IST.
  const lastMinuteBefore = new Date('2026-12-31T18:29:00.000Z')
  const switchMoment = new Date('2026-12-31T18:30:00.000Z')

  it('switches at midnight IST on 1 January 2027', () => {
    expect(MANDATE_TRIALS_FROM.toISOString()).toBe(switchMoment.toISOString())
    expect(offer({ now: lastMinuteBefore })).toEqual({ kind: 'no_payment', endsAt: trialEndsAt(lastMinuteBefore, 'creator_pro') })
    expect(offer({ now: switchMoment })).toEqual({ kind: 'mandate', endsAt: new Date('2027-01-31T18:30:00.000Z') })
    expect(offer({ subject: organization, now: switchMoment })).toEqual({ kind: 'mandate', endsAt: new Date('2027-01-31T18:30:00.000Z') })
    // One calendar month, clamped at month end like a mandate (31 Jan + 1 month = 28 Feb).
    expect(offer({ now: new Date('2027-01-31T06:00:00.000Z') })).toEqual({ kind: 'mandate', endsAt: new Date('2027-02-28T06:00:00.000Z') })
  })

  it('keeps today’s no-payment trial before the date for everyone else, whatever their country', () => {
    expect(offer({ now: NOW, outsideIndia: true })).toEqual({ kind: 'no_payment', endsAt: trialEndsAt(NOW, 'creator_pro') })
    expect(offer({ subject: organization, now: NOW })).toEqual({ kind: 'no_payment', endsAt: trialEndsAt(NOW, 'organization_pro') })
  })

  it('gives early-access test subjects the auto-pay trial before the date, with the test length only then', () => {
    const early = { ...settings, earlyAccessProfileIds: [profileId.toUpperCase()], earlyAccessCompanyIds: [companyId] }
    expect(isEarlyAccessSubject(member, early)).toBe(true)
    expect(isEarlyAccessSubject({ kind: 'profile', profileId: companyId }, early)).toBe(false)
    expect(offer({ now: NOW, settings: early })).toEqual({ kind: 'mandate', endsAt: new Date('2026-11-01T06:00:00.000Z') })
    expect(offer({ subject: organization, now: NOW, settings: early })).toEqual({ kind: 'mandate', endsAt: new Date('2026-11-01T06:00:00.000Z') })
    const test = { ...early, testTrialDays: 3 }
    expect(offer({ now: NOW, settings: test })).toEqual({ kind: 'mandate', endsAt: addDays(NOW, 3) })
    // Never shorter than 2 days (a mandate's first charge must be more than a day after setup), never over 31.
    expect(offer({ now: NOW, settings: { ...early, testTrialDays: 1 } })).toEqual({ kind: 'mandate', endsAt: addDays(NOW, 2) })
    expect(offer({ now: NOW, settings: { ...early, testTrialDays: 90 } })).toEqual({ kind: 'mandate', endsAt: addDays(NOW, 31) })
    // From the switch date the test length no longer applies, and someone not on the list is not early.
    expect(offer({ now: switchMoment, settings: test })).toEqual({ kind: 'mandate', endsAt: new Date('2027-01-31T18:30:00.000Z') })
    expect(offer({ subject: { kind: 'profile', profileId: '66666666-6666-4666-8666-666666666666' }, now: NOW, settings: test })).toMatchObject({ kind: 'no_payment' })
  })

  it('does not offer the auto-pay trial outside India while that switch is off', () => {
    expect(offer({ now: switchMoment, outsideIndia: true })).toEqual({ kind: 'none', reason: 'outside_india' })
    expect(offer({ now: NOW, outsideIndia: true, settings: { ...settings, earlyAccessProfileIds: [profileId] } })).toEqual({ kind: 'none', reason: 'outside_india' })
    expect(offer({ now: switchMoment, outsideIndia: true, settings: { ...settings, trialsOutsideIndia: true } })).toMatchObject({ kind: 'mandate' })
  })

  it('one trial ever (old or new terms), and never over a current plan', async () => {
    const memory = createMemoryBillingStore(() => NOW)
    const { trial, access } = await startTrial(memory.store, { subject: member, actor, now: NOW })
    expect(offer({ now: switchMoment, trial, currentAccess: access })).toEqual({ kind: 'none', reason: 'already_used' })
    expect(offer({ now: switchMoment, trial })).toEqual({ kind: 'none', reason: 'already_used' })
    expect(offer({ now: switchMoment, currentAccess: access })).toEqual({ kind: 'none', reason: 'plan_current' })
    expect(offer({ now: NOW, currentAccess: access })).toEqual({ kind: 'none', reason: 'plan_current' })
  })
})

describe('the no-payment trial around the switch date (owner 10 Dec)', () => {
  it('can no longer be started by anyone from 1 January 2027, and nothing is written', async () => {
    const memory = createMemoryBillingStore(() => MANDATE_TRIALS_FROM)
    await expect(startTrial(memory.store, { subject: member, actor, now: MANDATE_TRIALS_FROM })).rejects.toMatchObject({ code: 'mandate_required' })
    await expect(startTrial(memory.store, { subject: organization, actor, now: addDays(MANDATE_TRIALS_FROM, 40) })).rejects.toBeInstanceOf(TrialNotAvailableError)
    expect(memory.trials.size).toBe(0)
    expect(memory.access.size).toBe(0)
    // The last minute before the switch still starts the old trial, on the old terms.
    const before = await startTrial(memory.store, { subject: member, actor, now: new Date(MANDATE_TRIALS_FROM.getTime() - 60_000) })
    expect(before.trial).toMatchObject({ terms: 'no_payment', checkoutId: null })
  })

  it('is not started for an early-access subject, who is offered the auto-pay trial instead', async () => {
    const memory = createMemoryBillingStore(() => NOW)
    const settings = { ...SITE_SETTING_DEFAULTS.plan_trials_2027, earlyAccessProfileIds: [profileId] }
    await expect(startTrial(memory.store, { subject: member, actor, now: NOW, settings })).rejects.toMatchObject({ code: 'mandate_required' })
    await expect(startTrial(memory.store, { subject: organization, actor, now: NOW, settings })).resolves.toMatchObject({ trial: { terms: 'no_payment' } })
  })

  it('old trials keep working after the switch date: admin extend and end, reminders, closing', async () => {
    const memory = createMemoryBillingStore(() => NOW)
    const admin = { type: 'admin' as const, profileId: '99999999-9999-4999-8999-999999999999' }
    const started = new Date('2026-12-20T06:00:00.000Z')
    const { trial } = await startTrial(memory.store, { subject: member, actor, now: started })
    const extended = await extendTrial(memory.store, { trialId: trial.id, endsAt: new Date('2027-04-01T06:00:00.000Z'), actor: admin, now: addDays(MANDATE_TRIALS_FROM, 1) })
    expect(extended.trial).toMatchObject({ terms: 'no_payment', endsAt: '2027-04-01T06:00:00.000Z' })
    expect(dueTrialReminders(extended.trial, new Date('2027-03-25T06:00:00.000Z'))).toMatchObject([{ days: 7, terms: 'no_payment', firstCharge: null }])
    const closed = await closeTrialRecord(memory.store, extended.trial, new Date('2027-04-02T06:00:00.000Z'))
    expect(closed).toMatchObject({ endedReason: 'expired' })
    const { trial: other } = await startTrial(memory.store, { subject: organization, actor, now: started })
    await expect(endTrial(memory.store, { trialId: other.id, actor: admin, now: addDays(MANDATE_TRIALS_FROM, 2) })).resolves.toMatchObject({ trial: { endedReason: 'admin_ended' } })
  })
})

describe('auto-pay (mandate) trial records (owner 10 Dec)', () => {
  const AFTER = new Date('2027-01-05T06:00:00.000Z')
  const TRIAL_UNTIL = new Date('2027-02-05T06:00:00.000Z')
  const at = (days: number) => addDays(AFTER, days)

  async function approved() {
    const memory = createMemoryBillingStore(() => AFTER)
    const checkout = memory.seedCheckout({ price: testPrice(), subject: member, startsAt: TRIAL_UNTIL, trialUntil: TRIAL_UNTIL.toISOString() })
    await applyMandateUpdate(memory.store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: AFTER, nextScheduleDate: TRIAL_UNTIL }, AFTER)
    const trial = [...memory.trials.values()][0]!
    return { memory, checkout, trial }
  }

  function chargeAt(date: Date, status: 'SUCCESS' | 'FAILED') {
    return { paymentId: `p_${status}`, cfPaymentId: `cf_${status}`, paymentType: 'CHARGE' as const, status, amountMinor: 10000, currency: 'INR', scheduledFor: null, initiatedAt: date.toISOString(), completedAt: null, failureReason: status === 'FAILED' ? 'Insufficient balance' : null }
  }

  it('stays open after the end while the first charge may still come, then converts on the first payment', async () => {
    const { memory, checkout, trial } = await approved()
    expect(trial).toMatchObject({ terms: 'mandate', checkoutId: checkout.id, endsAt: TRIAL_UNTIL.toISOString() })
    expect(await closeTrialRecord(memory.store, trial, at(10))).toMatchObject({ endedAt: null })
    // The trial end has passed, the first charge is in flight: left open.
    expect(await closeTrialRecord(memory.store, trial, addDays(TRIAL_UNTIL, 1))).toMatchObject({ endedAt: null })
    await applyMandatePayment(memory.store, checkout.id, { payment: chargeAt(TRIAL_UNTIL, 'SUCCESS'), occurredAt: TRIAL_UNTIL }, addDays(TRIAL_UNTIL, 1))
    const closed = await closeTrialRecord(memory.store, trial, addDays(TRIAL_UNTIL, 1))
    expect(closed).toMatchObject({ endedReason: 'converted', endedAt: addDays(TRIAL_UNTIL, 1).toISOString() })
    expect(memory.audits.at(-1)).toMatchObject({ action: 'trial_closed', details: expect.objectContaining({ reason: 'converted', terms: 'mandate' }) })
  })

  it('expires once the mandate is cancelled and the end has passed, or when a failed first charge lapses after its grace', async () => {
    const cancelled = await approved()
    await applyCancellation(cancelled.memory.store, cancelled.checkout.id, { now: at(3), actor, reason: 'member_cancelled' })
    expect(await closeTrialRecord(cancelled.memory.store, cancelled.trial, at(10))).toMatchObject({ endedAt: null })
    expect(await closeTrialRecord(cancelled.memory.store, cancelled.trial, TRIAL_UNTIL)).toMatchObject({ endedReason: 'expired' })

    const failed = await approved()
    await applyMandatePayment(failed.memory.store, failed.checkout.id, { payment: chargeAt(TRIAL_UNTIL, 'FAILED'), occurredAt: TRIAL_UNTIL }, TRIAL_UNTIL)
    // In the grace period after the failed charge (Cashfree retries): still open.
    expect(await closeTrialRecord(failed.memory.store, failed.trial, addDays(TRIAL_UNTIL, 2))).toMatchObject({ endedAt: null })
    expect(await closeTrialRecord(failed.memory.store, failed.trial, addDays(TRIAL_UNTIL, 4))).toMatchObject({ endedReason: 'expired' })
  })

  it('cannot be extended or ended by an admin here: its date lives at Cashfree', async () => {
    const { memory, trial } = await approved()
    const admin = { type: 'admin' as const, profileId: '99999999-9999-4999-8999-999999999999' }
    await expect(extendTrial(memory.store, { trialId: trial.id, endsAt: at(60), actor: admin, now: at(1) })).rejects.toBeInstanceOf(TrialManagedByMandateError)
    await expect(endTrial(memory.store, { trialId: trial.id, actor: admin, now: at(1) })).rejects.toBeInstanceOf(TrialManagedByMandateError)
    expect(memory.trials.get(trial.id)).toMatchObject({ endsAt: TRIAL_UNTIL.toISOString(), endedAt: null })
  })

  it('reminds with the first payment’s amount and date while auto-pay is on, and not at all once it is cancelled', async () => {
    const { memory, checkout, trial } = await approved()
    const weekBefore = addDays(TRIAL_UNTIL, -7)
    const live = await memory.store.getCheckout(checkout.id)
    expect(dueTrialReminders(trial, weekBefore, { checkout: live })).toEqual([
      { trial, days: 7, daysLeft: 7, terms: 'mandate', firstCharge: { amountMinor: 10000, interval: 'month', on: TRIAL_UNTIL.toISOString(), discounted: false, couponFreeTime: false } },
    ])
    // Without its checkout an auto-pay trial is never reminded (no charge date to state).
    expect(dueTrialReminders(trial, weekBefore)).toEqual([])
    await applyCancellation(memory.store, checkout.id, { now: at(3), actor, reason: 'member_cancelled' })
    expect(dueTrialReminders(trial, weekBefore, { checkout: await memory.store.getCheckout(checkout.id) })).toEqual([])
  })

  it('owner 13 Dec: reminds an auto-pay trial 7 days and 3 days before its first payment, once each, never at 1 day', async () => {
    const { memory, checkout, trial } = await approved()
    const live = await memory.store.getCheckout(checkout.id)
    expect(trialReminderWindows('mandate')).toEqual([7, 3])
    expect(trialReminderWindows('no_payment')).toEqual([7, 1])
    expect(dueTrialReminders(trial, addDays(TRIAL_UNTIL, -8), { checkout: live })).toEqual([])
    expect(dueTrialReminders(trial, addDays(TRIAL_UNTIL, -7), { checkout: live })).toMatchObject([{ days: 7, daysLeft: 7 }])
    const sent7 = await memory.store.updateTrial(trial.id, reminderSentPatch(7, addDays(TRIAL_UNTIL, -7)))
    expect(dueTrialReminders(sent7, addDays(TRIAL_UNTIL, -6), { checkout: live })).toEqual([])
    expect(dueTrialReminders(sent7, addDays(TRIAL_UNTIL, -3.5), { checkout: live })).toEqual([])
    expect(dueTrialReminders(sent7, addDays(TRIAL_UNTIL, -3), { checkout: live })).toMatchObject([{ days: 3, daysLeft: 3 }])
    // Only the most urgent window: approved with 5 days left, the 3-day reminder comes later, not both at once.
    expect(dueTrialReminders(trial, addDays(TRIAL_UNTIL, -5), { checkout: live })).toMatchObject([{ days: 7, daysLeft: 5 }])
    expect(dueTrialReminders(trial, addDays(TRIAL_UNTIL, -2), { checkout: live })).toMatchObject([{ days: 3, daysLeft: 2 }])
    const sent3 = await memory.store.updateTrial(trial.id, reminderSentPatch(3, addDays(TRIAL_UNTIL, -3)))
    expect(sent3).toMatchObject({ reminder1dSentAt: addDays(TRIAL_UNTIL, -3).toISOString() })
    expect(dueTrialReminders(sent3, addDays(TRIAL_UNTIL, -1), { checkout: live })).toEqual([])
    // Its in-app key never collides with an old trial's 1-day key.
    expect(trialReminderDedupeKey(trial, 3)).toBe(`plan_trial_ending:3d:${trial.id}`)
    expect(trialReminderDedupeKey(trial, 1)).toBe(`plan_trial_ending:1d:${trial.id}`)
  })

  it('reminds 7 days and 3 days before the first payment, which a free-month coupon moves past the trial end', async () => {
    const memory = createMemoryBillingStore(() => AFTER)
    const couponUntil = new Date('2027-03-05T06:00:00.000Z')
    const checkout = memory.seedCheckout({
      price: testPrice(), subject: member, startsAt: couponUntil, couponFreeUntil: couponUntil.toISOString(), trialUntil: TRIAL_UNTIL.toISOString(),
    })
    await applyMandateUpdate(memory.store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: AFTER, nextScheduleDate: couponUntil }, AFTER)
    const trial = [...memory.trials.values()][0]!
    const live = await memory.store.getCheckout(checkout.id)
    expect(trial.endsAt).toBe(TRIAL_UNTIL.toISOString())
    expect(live?.nextChargeAt).toBe(couponUntil.toISOString())

    // Not before the trial end: nothing is charged then.
    expect(dueTrialReminders(trial, addDays(TRIAL_UNTIL, -7), { checkout: live })).toEqual([])
    expect(dueTrialReminders(trial, addDays(TRIAL_UNTIL, -3), { checkout: live })).toEqual([])
    expect(dueTrialReminders(trial, addDays(TRIAL_UNTIL, -1), { checkout: live })).toEqual([])
    // The trial end has passed; the record stays open until the first payment, which is still to come.
    const stillOpen = await closeTrialRecord(memory.store, trial, addDays(TRIAL_UNTIL, 1))
    expect(stillOpen).toMatchObject({ endedAt: null })
    expect(dueTrialReminders(stillOpen, addDays(couponUntil, -8), { checkout: live })).toEqual([])
    expect(dueTrialReminders(stillOpen, addDays(couponUntil, -7), { checkout: live })).toEqual([{
      trial: stillOpen, days: 7, daysLeft: 7, terms: 'mandate',
      firstCharge: { amountMinor: 10000, interval: 'month', on: couponUntil.toISOString(), discounted: false, couponFreeTime: true },
    }])
    const sent7 = await memory.store.updateTrial(trial.id, { reminder7dSentAt: addDays(couponUntil, -7).toISOString() })
    expect(dueTrialReminders(sent7, addDays(couponUntil, -4), { checkout: live })).toEqual([])
    expect(dueTrialReminders(sent7, addDays(couponUntil, -3), { checkout: live })).toMatchObject([{ days: 3, daysLeft: 3 }])
    // The 3-day window is kept in reminder_1d_sent_at: once sent, nothing more (no 1-day reminder for an auto-pay trial).
    const sent3 = await memory.store.updateTrial(trial.id, reminderSentPatch(3, addDays(couponUntil, -3)))
    expect(sent3.reminder1dSentAt).toBe(addDays(couponUntil, -3).toISOString())
    expect(dueTrialReminders(sent3, addDays(couponUntil, -1), { checkout: live })).toEqual([])
    expect(dueTrialReminders(sent3, addDays(couponUntil, -0.1), { checkout: live })).toEqual([])
    expect(dueTrialReminders(sent7, addDays(couponUntil, 0.1), { checkout: live })).toEqual([])
    // A closed record gets none.
    expect(dueTrialReminders({ ...sent7, endedAt: addDays(couponUntil, -2).toISOString(), endedReason: 'expired' }, addDays(couponUntil, -1), { checkout: live })).toEqual([])
  })

  it('tells the discounted first payment of a 1–99% coupon on a trial checkout', async () => {
    const memory = createMemoryBillingStore(() => AFTER)
    const checkout = memory.seedCheckout({
      price: testPrice({ interval: 'year', amountMinor: 99900 }), subject: member, startsAt: TRIAL_UNTIL, trialUntil: TRIAL_UNTIL.toISOString(),
      chargeMode: 'merchant', couponAmountMinor: 79900, couponPayments: 1,
    })
    await applyMandateUpdate(memory.store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: AFTER }, AFTER)
    const trial = [...memory.trials.values()][0]!
    expect(dueTrialReminders(trial, addDays(TRIAL_UNTIL, -7), { checkout: await memory.store.getCheckout(checkout.id) })).toMatchObject([{
      days: 7, firstCharge: { amountMinor: 79900, interval: 'year', on: TRIAL_UNTIL.toISOString(), discounted: true, couponFreeTime: false },
    }])
  })
})
