import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { discoverableProfileSql, testAccountFlagReady } from '@/features/profiles/test-account-flag'
import { createResendEmailClient, loadResendApiKey, ResendApiError, type ResendEmailClient } from '@/lib/email/resend'
import { withEmailSuppression } from '@/lib/email/suppression'
import { siteSettingsRepository } from '@/features/site-settings/repository'
import { SITE_SETTING_DEFAULTS } from '@/features/site-settings/schemas'
import { SUPPORT_EMAIL_FROM, supportSiteUrl } from '@/features/support/support-email'
import { SUPPORT_OPERATIONS_EMAIL } from '@/features/support/topics'

/**
 * Sign-up protection, rule 5 (owner, 1 Dec): once an hour the outbox worker counts the accounts created in the last
 * 60 minutes (leaving out load-test accounts and the CI runs' @example.com accounts). When there are more than the
 * threshold in Admin › Settings › Sign-up protection (50 by default), the owner is emailed once for that spike: the
 * count, the threshold, the window and a link to Admin › Users › Possibly linked accounts. Never names, email
 * addresses or IP addresses, in the email or in the logs. Nothing is blocked or banned automatically.
 *
 * "Once per spike": a sent alert leaves an audit_events row (action signup.spike_alerted, no actor); no further alert
 * is sent while one is younger than ALERT_QUIET_HOURS. A failed send leaves no row, so the next hour tries again.
 */
type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>
type Sender = Pick<ResendEmailClient, 'sendEmail'>

export const SIGNUP_SPIKE_CHECK_MS = 60 * 60 * 1000
export const SIGNUP_SPIKE_WINDOW_MINUTES = 60
export const ALERT_QUIET_HOURS = 6
export const SIGNUP_SPIKE_AUDIT_ACTION = 'signup.spike_alerted'

export type SignupSpikeDecision = 'quiet' | 'alert' | 'already_alerted'

/** Pure: over the threshold (strictly more accounts) and not alerted for this spike yet. */
export function decideSignupSpike(input: { count: number; threshold: number; alertedRecently: boolean }): SignupSpikeDecision {
  if (!(input.count > input.threshold)) return 'quiet'
  return input.alertedRecently ? 'already_alerted' : 'alert'
}

export function signupSpikeRecipient(environment: Record<string, string | undefined> = process.env) {
  const configured = environment.SIGNUP_ALERT_EMAIL?.trim().toLowerCase()
  return configured && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(configured) ? configured : SUPPORT_OPERATIONS_EMAIL
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/** Counts and a link only. */
export function renderSignupSpikeEmail(input: { count: number; threshold: number; windowMinutes: number; siteUrl: string }) {
  const link = `${input.siteUrl}/admin/users/linked`
  const subject = `Sign-up spike: ${input.count} new accounts in the last hour`
  const lines = [
    `${input.count} accounts were created on Sea N Shore in the last ${input.windowMinutes} minutes, more than the alert threshold of ${input.threshold} an hour.`,
    'Load-test and automated test accounts are not counted. Nothing has been blocked or suspended.',
    `Review possibly linked accounts: ${link}`,
    'You get this email once per spike. Change the threshold in Admin › Settings › Sign-up protection.',
  ]
  const html = [
    `<p>${input.count} accounts were created on Sea N Shore in the last ${input.windowMinutes} minutes, more than the alert threshold of ${input.threshold} an hour.</p>`,
    '<p>Load-test and automated test accounts are not counted. Nothing has been blocked or suspended.</p>',
    `<p><a href="${escapeHtml(link)}">Review possibly linked accounts</a></p>`,
    '<p>You get this email once per spike. Change the threshold in Admin › Settings › Sign-up protection.</p>',
  ].join('\n')
  return { subject, text: lines.join('\n\n'), html }
}

export function createSignupSpikeRepository(input: {
  query?: Query
  loadThreshold?: () => Promise<number>
  testAccountFlagReady?: () => Promise<boolean>
} = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))
  const flagReady = input.testAccountFlagReady ?? testAccountFlagReady
  const loadThreshold = input.loadThreshold
    ?? (async () => (await siteSettingsRepository.get('signup_protection')).spikeThresholdPerHour)

  return {
    /** The alert threshold, or the default (50) when the setting cannot be read. */
    async threshold(): Promise<number> {
      try {
        return await loadThreshold()
      } catch {
        return SITE_SETTING_DEFAULTS.signup_protection.spikeThresholdPerHour
      }
    },

    /**
     * Accounts created in the window, without load-test accounts, @example.com test accounts and (once 0125 is
     * applied) test / tutorial accounts.
     */
    async countRecentSignups(windowMinutes: number): Promise<number> {
      const rows = await queryRows(
        `select count(*)::int as count
         from public.profiles p
         where p.created_at > now() - make_interval(mins => $1::int)
           and not p.is_load_test
           and ${discoverableProfileSql('p', await flagReady())}
           and not exists (
             select 1 from public.identity_accounts ia
             where ia.profile_id = p.id and ia.email like '%@example.com'
           )`,
        [windowMinutes],
      )
      return Number(rows[0]?.count ?? 0)
    },

    async alertedWithin(hours: number): Promise<boolean> {
      const rows = await queryRows(
        `select exists (
           select 1 from public.audit_events
           where action = $1 and created_at > now() - make_interval(hours => $2::int)
         ) as alerted`,
        [SIGNUP_SPIKE_AUDIT_ACTION, hours],
      )
      return rows[0]?.alerted === true
    },

    async recordAlert(entry: { count: number; threshold: number; windowMinutes: number }) {
      await queryRows(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values (null, $1, 'signup_spike', 'hourly', $2::jsonb)`,
        [SIGNUP_SPIKE_AUDIT_ACTION, JSON.stringify(entry)],
      )
    },
  }
}

export type SignupSpikeRepository = ReturnType<typeof createSignupSpikeRepository>

export type SignupSpikeResult =
  | { status: 'quiet' | 'already_alerted'; count: number; threshold: number }
  | { status: 'sent'; count: number; threshold: number }
  | { status: 'send_failed' | 'disabled'; count: number; threshold: number }

export function createSignupSpikeCheck(input: {
  repository?: SignupSpikeRepository
  resend?: Sender | null
  loadApiKey?: () => Promise<string | null>
  recipient?: string
  siteUrl?: string
  now?: () => number
} = {}) {
  const repository = input.repository ?? createSignupSpikeRepository()
  const now = input.now ?? Date.now
  let client: Sender | null | undefined = input.resend

  async function resolveClient() {
    if (client !== undefined) return client
    const key = await (input.loadApiKey ?? loadResendApiKey)()
    // Not cached while missing, so a key added later is picked up on the next hourly run.
    if (!key) return null
    client = withEmailSuppression(createResendEmailClient({ apiKey: key }))
    return client
  }

  return {
    everyMs: SIGNUP_SPIKE_CHECK_MS,
    async run(): Promise<SignupSpikeResult> {
      const [threshold, count] = await Promise.all([
        repository.threshold(),
        repository.countRecentSignups(SIGNUP_SPIKE_WINDOW_MINUTES),
      ])
      if (!(count > threshold)) return { status: 'quiet', count, threshold }
      const decision = decideSignupSpike({ count, threshold, alertedRecently: await repository.alertedWithin(ALERT_QUIET_HOURS) })
      if (decision !== 'alert') return { status: decision, count, threshold }

      const sender = await resolveClient()
      if (!sender) return { status: 'disabled', count, threshold }
      const email = renderSignupSpikeEmail({ count, threshold, windowMinutes: SIGNUP_SPIKE_WINDOW_MINUTES, siteUrl: supportSiteUrl(input.siteUrl) })
      try {
        await sender.sendEmail({
          from: SUPPORT_EMAIL_FROM,
          to: input.recipient ?? signupSpikeRecipient(),
          subject: email.subject,
          text: email.text,
          html: email.html,
          // Two workers in the same hour send one email.
          idempotencyKey: `signup-spike/${Math.floor(now() / SIGNUP_SPIKE_CHECK_MS)}`,
          tags: [{ name: 'category', value: 'signup_spike_alert' }],
        })
      } catch (error) {
        // Counts and the error code only. No row is written, so the next hourly run tries again.
        console.error('[signup_spike_alert_send_failed]', {
          count,
          threshold,
          code: error instanceof ResendApiError ? error.code : error instanceof Error ? error.name : 'unknown_error',
        })
        return { status: 'send_failed', count, threshold }
      }
      await repository.recordAlert({ count, threshold, windowMinutes: SIGNUP_SPIKE_WINDOW_MINUTES })
      return { status: 'sent', count, threshold }
    },
  }
}
