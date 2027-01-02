import { withTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { getNewsletterConfig, newsletterSendingStatus } from '@/features/newsletter/config'
import { createSesV2Client } from '@/features/newsletter/ses-client'
import { emailSuppressions } from '@/lib/email/suppression'
import { logBillingEvent } from './cashfree-subscriptions'
import { syncPlanContentVisibility } from './plan-visibility'
import { MANDATE_TRIAL_REMINDER_DAYS, TRIAL_REMINDER_DAYS, type BillingSubject } from './plans'
import { subscriptionRepository, type SubscriptionRepository } from './subscription-repository'
import { createSqlBillingStore } from './subscription-store'
import type { BillingStore, CheckoutRecord, LedgerActor, TrialRecord } from './subscription-types'
import type { PlanTrials2027 } from '@/features/site-settings/schemas'
import { loadPlanTrialSettings } from './trial-offer'
import { closeTrialRecord, dueTrialReminders, endTrial, extendTrial, reminderSentPatch, startTrial, trialReminderCopy, trialReminderDedupeKey, type TrialReminder } from './trials'
import { createChargeNoticeMailer, type ChargeNoticeMailer } from './charge-notice'
import { mandateTrialReminderCopy, oldTrialReminderHtml } from './trial-emails'

/**
 * Free trials for Creator Pro and Organization Pro: start (member / organization admin),
 * extend and end (Sea N Shore admins), and the hourly sweep that closes ended trials and
 * sends the "ends in 7 days / tomorrow" reminders (in-app now; by email too once SES
 * production sending is enabled for the newsletter sender).
 *
 * Auto-pay trials (PR 3; owner 13 Dec): the reminders go 7 days and 3 days before the mandate's first payment (the
 * trial end, or later with a free-time coupon after the trial), worded with its amount, its date and the cancel-by
 * date (trial-emails.ts), by email through the billing emails' path (the charge notices' Resend sender, to each recipient's verified address) and in-app. The
 * Terms promise the email, so a reminder is only marked sent once the emails went out: with no email path, or when a
 * send fails, nothing is marked and the next run tries again (Resend's idempotency key per trial, window and
 * recipient stops a double email).
 */

type RunInTransaction = <T>(fn: (client: DatabaseQueryClient) => Promise<T>) => Promise<T>

export type TrialReminderMailer = (input: { to: string; subject: string; text: string; html?: string }) => Promise<boolean>

/** Sends through the newsletter's verified SES sender when production sending is on; otherwise a no-op. */
export function createTrialReminderMailer(env: Record<string, string | undefined> = process.env): TrialReminderMailer | null {
  const config = getNewsletterConfig(env)
  if (!newsletterSendingStatus(config).enabled || !config.fromAddress) return null
  const client = createSesV2Client({ region: config.region })
  return async ({ to, subject, text, html }) => {
    if (await emailSuppressions.isSuppressed(to)) return false
    await client.sendEmail({
      from: config.fromAddress!,
      to,
      subject,
      text,
      html: html ?? `<p>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p><p><a href="${config.siteUrl}/settings/billing">Choose a plan</a></p>`,
      configurationSetName: config.configurationSetName,
    })
    return true
  }
}

export function createTrialService(deps: {
  repository?: SubscriptionRepository
  transaction?: RunInTransaction
  storeFor?: (tx: DatabaseQueryClient) => BillingStore
  syncVisibility?: (subject: BillingSubject | null) => Promise<unknown>
  mailer?: TrialReminderMailer | null
  now?: () => Date
  log?: (message: string, details?: Record<string, unknown>) => void
  /** Auto-pay free trials (owner 10 Dec): the plan_trials_2027 site setting (a failed read is the default). */
  trialSettings?: () => Promise<PlanTrials2027>
  /** Auto-pay trials: the billing emails' path (Resend, as the charge notices); null = no email path yet. */
  billingMailer?: () => Promise<ChargeNoticeMailer | null>
  siteUrl?: string
} = {}) {
  const repository = deps.repository ?? subscriptionRepository
  const transaction: RunInTransaction = deps.transaction ?? withTransaction
  const storeFor = deps.storeFor ?? createSqlBillingStore
  const syncVisibility = deps.syncVisibility ?? ((subject: BillingSubject | null) => syncPlanContentVisibility(subject))
  const now = deps.now ?? (() => new Date())
  const log = deps.log ?? logBillingEvent
  const mailer = deps.mailer === undefined ? createTrialReminderMailer() : deps.mailer
  const billingMailer = deps.billingMailer ?? createChargeNoticeMailer()

  async function syncContent(subject: BillingSubject | null) {
    try {
      await syncVisibility(subject)
    } catch (error) {
      log('billing_plan_visibility_sync_failed', { subject: subject?.kind ?? 'all', message: error instanceof Error ? error.message : null })
    }
  }

  /** The no-payment trial: refused from 1 Jan 2027, and before it for the early-access subjects (trialOffer). */
  async function start(input: { subject: BillingSubject; actor: LedgerActor }) {
    const settings = await loadPlanTrialSettings(deps.trialSettings)
    const result = await transaction((tx) => startTrial(storeFor(tx), { subject: input.subject, actor: input.actor, now: now(), settings }))
    // Anything the owner published while on the free plan comes back straight away.
    await syncContent(input.subject)
    return result
  }

  async function extend(input: { trialId: string; endsAt: Date; actor: LedgerActor }) {
    const result = await transaction((tx) => extendTrial(storeFor(tx), { trialId: input.trialId, endsAt: input.endsAt, actor: input.actor, now: now() }))
    await syncContent(result.trial.subject)
    return result
  }

  async function end(input: { trialId: string; actor: LedgerActor }) {
    const result = await transaction((tx) => endTrial(storeFor(tx), { trialId: input.trialId, actor: input.actor, now: now() }))
    await syncContent(result.trial.subject)
    return result
  }

  async function remind(trial: TrialRecord, at: Date) {
    // An auto-pay trial is reminded only while its mandate can still take the first payment.
    const checkout: CheckoutRecord | null = trial.terms === 'mandate' && trial.checkoutId
      ? await transaction((tx) => storeFor(tx).getCheckout(trial.checkoutId!))
      : null
    const due = dueTrialReminders(trial, at, { checkout })
    let sent = 0
    for (const reminder of due) {
      if (reminder.terms === 'mandate') {
        if (!await remindMandate(trial, reminder, at)) continue
        await markSent(trial, reminder, at)
        sent += 1
        continue
      }
      const copy = trialReminderCopy(trial, reminder)
      const recipients = await repository.listTrialRecipients(trial.subject)
      for (const recipient of recipients) {
        await repository.upsertTrialNotification({ recipientId: recipient.profileId, dedupeKey: copy.dedupeKey })
        if (mailer && recipient.email) {
          try {
            await mailer({ to: recipient.email, subject: copy.subject, text: copy.text, html: oldTrialReminderHtml({ planCode: trial.planCode, daysLeft: reminder.daysLeft, siteUrl: deps.siteUrl }) })
          } catch (error) {
            log('billing_trial_reminder_email_failed', { trialId: trial.id, message: error instanceof Error ? error.message : null })
          }
        }
      }
      await markSent(trial, reminder, at)
      sent += 1
    }
    return sent
  }

  async function markSent(trial: TrialRecord, reminder: TrialReminder, at: Date) {
    // The second window (old trial: 1 day, auto-pay trial: 3 days) is kept in reminder_1d_sent_at (trials.ts).
    await transaction((tx) => storeFor(tx).updateTrial(trial.id, reminderSentPatch(reminder.days, at)))
  }

  /**
   * An auto-pay trial's reminder: the email to each manager with a verified address, then the in-app notice to every
   * manager. False (nothing marked, retried next run) without an email path; a failed send throws (the sweep counts it
   * and the next run tries again). Logs carry ids and counts, never an address or a name.
   */
  async function remindMandate(trial: TrialRecord, reminder: TrialReminder, at: Date) {
    // An auto-pay trial's windows are 7 and 3 days (trials.ts trialReminderWindows); 1 is an old trial's only.
    if (reminder.days === 1 || !reminder.firstCharge?.on) return false
    const send = await billingMailer().catch(() => null)
    if (!send) {
      log('billing_trial_reminder_mailer_unavailable', { trialId: trial.id, days: reminder.days })
      return false
    }
    const copy = mandateTrialReminderCopy({
      planCode: trial.planCode,
      days: reminder.days,
      now: at,
      trialStartedAt: trial.startedAt,
      trialEndsAt: trial.endsAt,
      firstCharge: { ...reminder.firstCharge, on: reminder.firstCharge.on },
      siteUrl: deps.siteUrl,
    })
    const dedupeKey = trialReminderDedupeKey(trial, reminder.days)
    const recipients = await repository.listChargeNoticeRecipients(trial.subject)
    let skipped = 0
    for (const recipient of recipients) {
      if (!recipient.email) continue
      let delivered: boolean
      try {
        delivered = await send({
          to: recipient.email,
          subject: copy.subject,
          text: copy.text,
          html: copy.html,
          idempotencyKey: `billing-trial-reminder/${trial.id}/${reminder.days}d/${recipient.profileId}`,
          category: 'billing_trial_reminder',
        })
      } catch (error) {
        // The error's name only: a provider message can carry the address.
        log('billing_trial_reminder_email_failed', { trialId: trial.id, days: reminder.days, message: error instanceof Error ? error.name : null })
        throw new Error('trial_reminder_email_failed')
      }
      if (!delivered) skipped += 1
    }
    for (const recipient of recipients) {
      await repository.upsertTrialNotification({ recipientId: recipient.profileId, dedupeKey, details: { terms: 'mandate', message: copy.notification } })
    }
    log('billing_trial_reminder_sent', { trialId: trial.id, days: reminder.days, recipients: recipients.length, emailed: recipients.filter((recipient) => recipient.email).length - skipped, skipped })
    return true
  }

  /** Hourly (from the billing sweep): close ended trial records, send due reminders. Idempotent. */
  async function sweep(at: Date = now()) {
    const summary = { closed: 0, reminders: 0, failures: 0 }
    const horizon = Math.max(...TRIAL_REMINDER_DAYS, ...MANDATE_TRIAL_REMINDER_DAYS)
    for (const trial of await repository.listOpenTrials(at, horizon)) {
      try {
        let open = trial
        if (Date.parse(trial.endsAt) <= at.getTime()) {
          open = await transaction((tx) => closeTrialRecord(storeFor(tx), trial, at))
          if (open.endedAt) {
            summary.closed += 1
            continue
          }
          // Still open after its end: an auto-pay trial whose first payment is still to come (a free-time coupon after
          // the trial) is reminded before that payment.
        }
        summary.reminders += await remind(open, at)
      } catch (error) {
        summary.failures += 1
        log('billing_trial_sweep_item_failed', { trialId: trial.id, message: error instanceof Error ? error.message : null })
      }
    }
    return summary
  }

  return { start, extend, end, sweep }
}

export type TrialService = ReturnType<typeof createTrialService>

let defaultService: TrialService | null = null
function service() {
  defaultService ??= createTrialService()
  return defaultService
}

export const trialService: TrialService = {
  start: (input) => service().start(input),
  extend: (input) => service().extend(input),
  end: (input) => service().end(input),
  sweep: (at) => service().sweep(at),
}

export function runTrialSweep(at: Date) {
  return trialService.sweep(at)
}
