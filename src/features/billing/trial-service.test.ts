import { describe, expect, it, vi } from 'vitest'
import type { DatabaseQueryClient } from '@/lib/db/client'
import { addDays, MANDATE_TRIALS_FROM } from './plans'
import { applyCancellation, applyMandateUpdate } from './subscription-ledger'
import { createMemoryBillingStore, testPrice } from './testing/memory-billing-store'
import type { SubscriptionRepository } from './subscription-repository'
import { createTrialReminderMailer, createTrialService } from './trial-service'

const profileId = '33333333-3333-4333-8333-333333333333'
const companyId = '55555555-5555-4555-8555-555555555555'
const NOW = new Date('2026-10-01T06:00:00.000Z')

type BillingEmail = { to: string; subject: string; text: string; html: string; idempotencyKey: string; category?: string }

function setup(options: { mailer?: ((input: { to: string; subject: string; text: string }) => Promise<boolean>) | null; emails?: boolean; now?: Date; earlyAccess?: boolean; billingMailer?: ((input: BillingEmail) => Promise<boolean>) | null } = {}) {
  let now = options.now ?? NOW
  const memory = createMemoryBillingStore(() => now)
  const notifications: Array<{ recipientId: string; dedupeKey: string; details?: unknown }> = []
  const billingEmails: BillingEmail[] = []
  const billingMailer = options.billingMailer === undefined
    ? vi.fn(async (input: BillingEmail) => { billingEmails.push(input); return true })
    : options.billingMailer
  const repository = {
    listOpenTrials: vi.fn(async (at: Date, withinDays: number) => [...memory.trials.values()].filter((trial) => !trial.endedAt && Date.parse(trial.endsAt) <= at.getTime() + withinDays * 86_400_000)),
    listTrialRecipients: vi.fn(async (subject: { kind: string; profileId?: string; companyId?: string }) => subject.kind === 'profile'
      ? [{ profileId: subject.profileId!, email: options.emails ? 'meera@example.com' : null }]
      : [{ profileId: 'owner-1', email: null }, { profileId: 'admin-1', email: options.emails ? 'admin@example.com' : null }]),
    upsertTrialNotification: vi.fn(async (input: { recipientId: string; dedupeKey: string; details?: unknown }) => { notifications.push(input) }),
    // Auto-pay trials: the billing emails' recipients (a verified address, or none).
    listChargeNoticeRecipients: vi.fn(async (subject: { kind: string; profileId?: string; companyId?: string }) => subject.kind === 'profile'
      ? [{ profileId: subject.profileId!, email: 'member@example.com' }]
      : [{ profileId: 'owner-1', email: 'owner@example.com' }, { profileId: 'admin-1', email: null }]),
  }
  const syncVisibility = vi.fn(async () => ({ hidden: 0, restored: 0 }))
  const log = vi.fn()
  const service = createTrialService({
    repository: repository as unknown as SubscriptionRepository,
    transaction: async (fn) => fn({} as DatabaseQueryClient),
    storeFor: () => memory.store,
    syncVisibility,
    mailer: options.mailer ?? null,
    billingMailer: async () => billingMailer,
    siteUrl: 'https://seanshore.example',
    now: () => now,
    log,
    trialSettings: async () => ({ earlyAccessProfileIds: options.earlyAccess ? [profileId] : [], earlyAccessCompanyIds: [], testTrialDays: null, refundWindow48h: false, trialsOutsideIndia: false, merchantChargedTrials: false }),
  })
  return { service, memory, repository, notifications, billingEmails, billingMailer, syncVisibility, log, setNow: (next: Date) => { now = next } }
}

describe('trial service', () => {
  it('starts a trial and brings the owner’s hidden items back at once', async () => {
    const { service, memory, syncVisibility } = setup()
    const { access } = await service.start({ subject: { kind: 'profile', profileId }, actor: { type: 'member', profileId } })
    expect(access.status).toBe('trialing')
    expect(syncVisibility).toHaveBeenCalledWith({ kind: 'profile', profileId })
    expect(memory.trials.size).toBe(1)
  })

  it('sends the 7-day and 1-day reminders once each, to every organization manager, and closes ended trials', async () => {
    const { service, memory, notifications, repository, setNow } = setup()
    const { trial } = await service.start({ subject: { kind: 'company', companyId }, actor: { type: 'member', profileId } })
    const endsAt = new Date(trial.endsAt)

    setNow(addDays(endsAt, -10))
    await expect(service.sweep()).resolves.toEqual({ closed: 0, reminders: 0, failures: 0 })

    setNow(addDays(endsAt, -7))
    await expect(service.sweep()).resolves.toMatchObject({ reminders: 1 })
    expect(notifications).toEqual([
      { recipientId: 'owner-1', dedupeKey: `plan_trial_ending:7d:${trial.id}` },
      { recipientId: 'admin-1', dedupeKey: `plan_trial_ending:7d:${trial.id}` },
    ])
    await expect(service.sweep()).resolves.toMatchObject({ reminders: 0 })

    // Old terms (owner 13 Dec): no 3-day reminder for a no-payment trial, the 1-day one as before.
    setNow(addDays(endsAt, -3))
    await expect(service.sweep()).resolves.toMatchObject({ reminders: 0 })

    setNow(addDays(endsAt, -1))
    await expect(service.sweep()).resolves.toMatchObject({ reminders: 1 })
    expect(notifications.at(-1)).toEqual({ recipientId: 'admin-1', dedupeKey: `plan_trial_ending:1d:${trial.id}` })
    expect(memory.trials.get(trial.id)).toMatchObject({ reminder7dSentAt: expect.any(String), reminder1dSentAt: expect.any(String) })

    setNow(addDays(endsAt, 1))
    await expect(service.sweep()).resolves.toMatchObject({ closed: 1, reminders: 0 })
    expect(memory.trials.get(trial.id)).toMatchObject({ endedReason: 'expired', endedAt: addDays(endsAt, 1).toISOString() })
    await expect(service.sweep()).resolves.toMatchObject({ closed: 0 })
    expect(repository.upsertTrialNotification).toHaveBeenCalledTimes(4)
  })

  it('emails the reminder too when a mailer is available, and keeps going when it fails', async () => {
    const mailer = vi.fn(async () => { throw new Error('ses down') })
    const { service, notifications, log, setNow } = setup({ mailer, emails: true })
    const { trial } = await service.start({ subject: { kind: 'profile', profileId }, actor: { type: 'member', profileId } })
    setNow(addDays(new Date(trial.endsAt), -7))
    await expect(service.sweep()).resolves.toMatchObject({ reminders: 1, failures: 0 })
    expect(mailer).toHaveBeenCalledWith(expect.objectContaining({ to: 'meera@example.com', subject: 'Your Creator Pro free trial ends in 7 days' }))
    expect(log).toHaveBeenCalledWith('billing_trial_reminder_email_failed', expect.any(Object))
    expect(notifications).toHaveLength(1)
  })

  it('has no mailer until SES production sending is enabled for the newsletter sender', () => {
    expect(createTrialReminderMailer({})).toBeNull()
    expect(createTrialReminderMailer({ NEWSLETTER_FROM_ADDRESS: 'Sea N Shore <news@example.com>', NEWSLETTER_SES_PRODUCTION_ACCESS: 'false' })).toBeNull()
  })

  it('lets admins extend and end a trial, syncing the owner’s content each time', async () => {
    const { service, syncVisibility, memory, setNow } = setup()
    const { trial } = await service.start({ subject: { kind: 'profile', profileId }, actor: { type: 'member', profileId } })
    const extended = await service.extend({ trialId: trial.id, endsAt: addDays(new Date(trial.endsAt), 14), actor: { type: 'admin', profileId: 'admin-1' } })
    expect(extended.trial.endsAt).toBe(addDays(new Date(trial.endsAt), 14).toISOString())
    setNow(addDays(NOW, 2))
    const ended = await service.end({ trialId: trial.id, actor: { type: 'admin', profileId: 'admin-1' } })
    expect(ended.access.status).toBe('expired')
    expect(await memory.store.getCurrentAccess({ kind: 'profile', profileId }, addDays(NOW, 2))).toBeNull()
    expect(syncVisibility).toHaveBeenCalledTimes(3)
  })

  it('refuses the no-payment trial from 1 January 2027, and before it for an early-access test account', async () => {
    const after = setup({ now: MANDATE_TRIALS_FROM })
    await expect(after.service.start({ subject: { kind: 'profile', profileId }, actor: { type: 'member', profileId } })).rejects.toMatchObject({ code: 'mandate_required' })
    expect(after.memory.trials.size).toBe(0)
    expect(after.syncVisibility).not.toHaveBeenCalled()
    const early = setup({ earlyAccess: true })
    await expect(early.service.start({ subject: { kind: 'profile', profileId }, actor: { type: 'member', profileId } })).rejects.toMatchObject({ code: 'mandate_required' })
    // A failed settings read is the default (nobody early): today's trial.
    const unreadable = createTrialService({
      repository: {} as SubscriptionRepository,
      transaction: async (fn) => fn({} as DatabaseQueryClient),
      storeFor: () => early.memory.store,
      syncVisibility: async () => null,
      mailer: null,
      now: () => NOW,
      log: vi.fn(),
      trialSettings: async () => { throw new Error('site_settings unreadable') },
    })
    await expect(unreadable.start({ subject: { kind: 'profile', profileId }, actor: { type: 'member', profileId } })).resolves.toMatchObject({ trial: { terms: 'no_payment' } })
  })

  it('reminds an auto-pay trial only while its mandate can take the first payment, and closes it like the ledger says', async () => {
    const after = new Date('2027-01-05T06:00:00.000Z')
    const trialUntil = new Date('2027-02-05T06:00:00.000Z')
    const { service, memory, notifications, setNow } = setup({ now: after })
    const subject = { kind: 'profile' as const, profileId }
    const live = memory.seedCheckout({ price: testPrice(), subject, startsAt: trialUntil, trialUntil: trialUntil.toISOString() })
    await applyMandateUpdate(memory.store, live.id, { providerStatus: 'ACTIVE', occurredAt: after, nextScheduleDate: trialUntil }, after)
    const trial = [...memory.trials.values()][0]!
    setNow(addDays(trialUntil, -7))
    await expect(service.sweep()).resolves.toMatchObject({ reminders: 1, failures: 0 })
    expect(notifications).toEqual([{
      recipientId: profileId,
      dedupeKey: `plan_trial_ending:7d:${trial.id}`,
      details: { terms: 'mandate', message: 'Your free month of Creator Pro ends on 5 Feb 2027. ₹100 will be taken automatically by auto-pay on 5 Feb 2027. To pay nothing, turn off auto-renew by 3 Feb 2027.' },
    }])

    // Auto-pay turned off: no charge is coming, so no 3-day reminder.
    await applyCancellation(memory.store, live.id, { now: addDays(trialUntil, -5), actor: { type: 'member', profileId }, reason: 'member_cancelled' })
    for (const day of [-3, -1]) {
      setNow(addDays(trialUntil, day))
      await expect(service.sweep()).resolves.toMatchObject({ reminders: 0, failures: 0 })
    }
    expect(notifications).toHaveLength(1)

    setNow(addDays(trialUntil, 0.1))
    await expect(service.sweep()).resolves.toMatchObject({ closed: 1 })
    expect(memory.trials.get(trial.id)).toMatchObject({ endedReason: 'expired' })
  })

  it('reminds an auto-pay trial with a free-month coupon 7 days and 3 days before its first payment, not before the trial end; old trials unchanged (7 days and 1 day)', async () => {
    const after = new Date('2027-01-09T06:00:00.000Z')
    const trialUntil = new Date('2027-02-09T06:00:00.000Z')
    const couponUntil = new Date('2028-02-09T06:00:00.000Z')
    const { service, memory, notifications, billingEmails, setNow } = setup({ now: after })
    const organization = { kind: 'company' as const, companyId }
    const live = memory.seedCheckout({
      price: testPrice({ planCode: 'organization_pro', interval: 'year', amountMinor: 999900 }), subject: organization,
      startsAt: couponUntil, couponFreeUntil: couponUntil.toISOString(), trialUntil: trialUntil.toISOString(),
    })
    await applyMandateUpdate(memory.store, live.id, { providerStatus: 'ACTIVE', occurredAt: after, nextScheduleDate: couponUntil }, after)
    const trial = [...memory.trials.values()][0]!
    expect(trial).toMatchObject({ terms: 'mandate', endsAt: trialUntil.toISOString() })
    // An old no-payment trial whose end is the same day: today's reminder, word for word, and no billing email.
    const old = await memory.store.insertTrial({ subject: { kind: 'profile', profileId }, planCode: 'creator_pro', startedBy: profileId, startedAt: addDays(couponUntil, -90).toISOString(), endsAt: couponUntil.toISOString() })

    for (const day of [-7, -3, -1]) {
      setNow(addDays(trialUntil, day))
      await expect(service.sweep()).resolves.toEqual({ closed: 0, reminders: 0, failures: 0 })
    }
    // Past the trial end the record stays open (the first payment is still to come) and nothing is sent yet.
    setNow(addDays(trialUntil, 1))
    await expect(service.sweep()).resolves.toEqual({ closed: 0, reminders: 0, failures: 0 })
    setNow(addDays(couponUntil, -8))
    await expect(service.sweep()).resolves.toEqual({ closed: 0, reminders: 0, failures: 0 })
    expect(notifications).toEqual([])
    expect(billingEmails).toEqual([])

    setNow(addDays(couponUntil, -7))
    await expect(service.sweep()).resolves.toEqual({ closed: 0, reminders: 2, failures: 0 })
    expect(billingEmails).toEqual([expect.objectContaining({
      to: 'owner@example.com',
      subject: 'Your free time ends on 9 Feb 2028',
      text: [
        'Your free time on Organization Pro ends on 9 Feb 2028. ₹9,999 will be taken automatically by auto-pay on 9 Feb 2028, and then every year until you cancel. To pay nothing, turn off auto-renew in the organization’s Plan & billing by 7 Feb 2028. Pro stays on until 9 Feb 2028.',
        'https://seanshore.example/settings/billing',
        'You get this email because an organization you manage on Sea N Shore has a free trial with auto-pay.',
      ].join('\n\n'),
      idempotencyKey: `billing-trial-reminder/${trial.id}/7d/owner-1`,
      category: 'billing_trial_reminder',
    })])
    const message = 'Your free time on Organization Pro ends on 9 Feb 2028. ₹9,999 will be taken automatically by auto-pay on 9 Feb 2028. To pay nothing, turn off auto-renew by 7 Feb 2028.'
    expect(notifications).toEqual([
      { recipientId: 'owner-1', dedupeKey: `plan_trial_ending:7d:${trial.id}`, details: { terms: 'mandate', message } },
      { recipientId: 'admin-1', dedupeKey: `plan_trial_ending:7d:${trial.id}`, details: { terms: 'mandate', message } },
      { recipientId: profileId, dedupeKey: `plan_trial_ending:7d:${old.id}` },
    ])
    await expect(service.sweep()).resolves.toMatchObject({ reminders: 0 })

    // Owner (13 Dec): the auto-pay trial's second reminder is 3 days before; the old trial's is still 1 day before.
    setNow(addDays(couponUntil, -4))
    await expect(service.sweep()).resolves.toEqual({ closed: 0, reminders: 0, failures: 0 })
    setNow(addDays(couponUntil, -3))
    await expect(service.sweep()).resolves.toEqual({ closed: 0, reminders: 1, failures: 0 })
    expect(billingEmails.at(-1)).toMatchObject({
      subject: 'Your free time ends on 9 Feb 2028',
      text: expect.stringMatching(/^Your free time on Organization Pro ends on 9 Feb 2028\. .* To pay nothing, turn off auto-renew in the organization’s Plan & billing by 7 Feb 2028\. Pro stays on until 9 Feb 2028\.\n\n/),
      idempotencyKey: `billing-trial-reminder/${trial.id}/3d/owner-1`,
    })
    expect(billingEmails).toHaveLength(2)
    const message3 = 'Your free time on Organization Pro ends on 9 Feb 2028. ₹9,999 will be taken automatically by auto-pay on 9 Feb 2028. To pay nothing, turn off auto-renew by 7 Feb 2028.'
    expect(notifications.slice(3)).toEqual([
      { recipientId: 'owner-1', dedupeKey: `plan_trial_ending:3d:${trial.id}`, details: { terms: 'mandate', message: message3 } },
      { recipientId: 'admin-1', dedupeKey: `plan_trial_ending:3d:${trial.id}`, details: { terms: 'mandate', message: message3 } },
    ])
    // The 3-day window is kept in reminder_1d_sent_at.
    expect(memory.trials.get(trial.id)).toMatchObject({ reminder7dSentAt: addDays(couponUntil, -7).toISOString(), reminder1dSentAt: addDays(couponUntil, -3).toISOString(), endedAt: null })
    await expect(service.sweep()).resolves.toMatchObject({ reminders: 0 })

    setNow(addDays(couponUntil, -1))
    await expect(service.sweep()).resolves.toEqual({ closed: 0, reminders: 1, failures: 0 })
    expect(billingEmails).toHaveLength(2)
    expect(notifications.slice(5)).toEqual([{ recipientId: profileId, dedupeKey: `plan_trial_ending:1d:${old.id}` }])
    expect(memory.trials.get(old.id)).toMatchObject({ reminder1dSentAt: addDays(couponUntil, -1).toISOString() })
    expect(memory.trials.get(trial.id)).toMatchObject({ reminder1dSentAt: addDays(couponUntil, -3).toISOString() })
  })

  it('reminds an auto-pay trial without a coupon before its end, by email to the member', async () => {
    const after = new Date('2027-01-09T06:00:00.000Z')
    const trialUntil = new Date('2027-02-09T06:00:00.000Z')
    const { service, memory, billingEmails, setNow } = setup({ now: after })
    const live = memory.seedCheckout({ price: testPrice({ amountMinor: 9900 }), subject: { kind: 'profile', profileId }, startsAt: trialUntil, trialUntil: trialUntil.toISOString() })
    await applyMandateUpdate(memory.store, live.id, { providerStatus: 'ACTIVE', occurredAt: after, nextScheduleDate: trialUntil }, after)
    setNow(addDays(trialUntil, -7))
    await expect(service.sweep()).resolves.toMatchObject({ reminders: 1, failures: 0 })
    setNow(addDays(trialUntil, -3))
    await expect(service.sweep()).resolves.toMatchObject({ reminders: 1, failures: 0 })
    // No third reminder the day before (owner 13 Dec: 7 days and 3 days).
    setNow(addDays(trialUntil, -1))
    await expect(service.sweep()).resolves.toMatchObject({ reminders: 0, failures: 0 })
    expect(billingEmails.map((email) => [email.to, email.subject, email.idempotencyKey])).toEqual([
      ['member@example.com', 'Your free trial ends on 9 Feb 2027', expect.stringMatching(/\/7d\//)],
      ['member@example.com', 'Your free trial ends on 9 Feb 2027', expect.stringMatching(/\/3d\//)],
    ])
    expect(billingEmails[1]!.text.split('\n\n')[0]).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹99 will be taken automatically by auto-pay on 9 Feb 2027, and then every month until you cancel. To pay nothing, turn off auto-renew in Settings → Membership & billing by 7 Feb 2027. Pro stays on until 9 Feb 2027.')
  })

  it('a late sweep past the cancel-by day says the first payment may already be at the bank', async () => {
    const after = new Date('2027-01-09T06:00:00.000Z')
    const trialUntil = new Date('2027-02-09T06:00:00.000Z')
    const { service, memory, billingEmails, notifications, setNow } = setup({ now: after })
    const live = memory.seedCheckout({ price: testPrice({ amountMinor: 9900 }), subject: { kind: 'profile', profileId }, startsAt: trialUntil, trialUntil: trialUntil.toISOString() })
    await applyMandateUpdate(memory.store, live.id, { providerStatus: 'ACTIVE', occurredAt: after, nextScheduleDate: trialUntil }, after)
    const trial = [...memory.trials.values()][0]!
    await memory.store.updateTrial(trial.id, { reminder7dSentAt: addDays(trialUntil, -7).toISOString() })
    // 8 Feb 2027, 11:30 IST: the 3-day reminder never went out, and 7 Feb (the cancel-by date) is over.
    setNow(addDays(trialUntil, -1))
    await expect(service.sweep()).resolves.toMatchObject({ reminders: 1, failures: 0 })
    expect(billingEmails).toHaveLength(1)
    expect(billingEmails[0]!.text.split('\n\n')[0]).toBe('Your free month of Creator Pro ends on 9 Feb 2027. ₹99 will be taken automatically by auto-pay on 9 Feb 2027, and then every month until you cancel. The first payment may already have been sent to your bank, so turning off auto-renew now may not stop it.')
    expect(notifications).toEqual([{
      recipientId: profileId,
      dedupeKey: `plan_trial_ending:3d:${trial.id}`,
      details: { terms: 'mandate', message: 'Your free month of Creator Pro ends on 9 Feb 2027. ₹99 will be taken automatically by auto-pay on 9 Feb 2027. The first payment may already have been sent to your bank, so turning off auto-renew now may not stop it.' },
    }])
  })

  it('keeps an auto-pay trial’s reminder for the next run when there is no email path or a send fails', async () => {
    const after = new Date('2027-01-09T06:00:00.000Z')
    const trialUntil = new Date('2027-02-09T06:00:00.000Z')
    const failing = vi.fn(async () => { throw new Error('resend down') })
    const { service, memory, notifications, log, setNow } = setup({ now: after, billingMailer: failing })
    const live = memory.seedCheckout({ price: testPrice(), subject: { kind: 'profile', profileId }, startsAt: trialUntil, trialUntil: trialUntil.toISOString() })
    await applyMandateUpdate(memory.store, live.id, { providerStatus: 'ACTIVE', occurredAt: after, nextScheduleDate: trialUntil }, after)
    const trial = [...memory.trials.values()][0]!
    setNow(addDays(trialUntil, -7))
    await expect(service.sweep()).resolves.toEqual({ closed: 0, reminders: 0, failures: 1 })
    expect(log).toHaveBeenCalledWith('billing_trial_reminder_email_failed', { trialId: trial.id, days: 7, message: 'Error' })
    expect(log).toHaveBeenCalledWith('billing_trial_sweep_item_failed', { trialId: trial.id, message: 'trial_reminder_email_failed' })
    expect(notifications).toEqual([])
    expect(memory.trials.get(trial.id)).toMatchObject({ reminder7dSentAt: null })

    const noPath = setup({ now: after, billingMailer: null })
    const seeded = noPath.memory.seedCheckout({ price: testPrice(), subject: { kind: 'profile', profileId }, startsAt: trialUntil, trialUntil: trialUntil.toISOString() })
    await applyMandateUpdate(noPath.memory.store, seeded.id, { providerStatus: 'ACTIVE', occurredAt: after, nextScheduleDate: trialUntil }, after)
    noPath.setNow(addDays(trialUntil, -7))
    await expect(noPath.service.sweep()).resolves.toEqual({ closed: 0, reminders: 0, failures: 0 })
    expect(noPath.log).toHaveBeenCalledWith('billing_trial_reminder_mailer_unavailable', expect.objectContaining({ days: 7 }))
    expect(noPath.notifications).toEqual([])
    expect([...noPath.memory.trials.values()][0]).toMatchObject({ reminder7dSentAt: null })
  })
})
