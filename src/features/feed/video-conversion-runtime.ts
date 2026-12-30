import { createHash } from 'node:crypto'
import { CancelJobCommand, CreateJobCommand, GetJobCommand, MediaConvertClient } from '@aws-sdk/client-mediaconvert'
import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { deleteMediaObject, headMediaObject, readMediaObjectPrefix } from '@/lib/aws/storage'
import { createResendEmailClient, loadResendApiKey, type ResendEmailClient } from '@/lib/email/resend'
import { withEmailSuppression } from '@/lib/email/suppression'
import { prepareMediaForCdn } from '@/lib/media-cdn/prepare-media'
import { SUPPORT_EMAIL_FROM, supportSiteUrl } from '@/features/support/support-email'
import { SUPPORT_OPERATIONS_EMAIL } from '@/features/support/topics'
import { feedVideoConversionEnabled } from './video-conversion-switch'
import { renderFeedVideoCapEmail, runFeedVideoConversionSweep, type FeedVideoCapAlert } from './video-conversion-worker'
import type { Query } from './video-conversions'
import { runFeedVideoRetentionSweep } from './video-retention'

type Environment = Record<string, string | undefined>
type Sender = Pick<ResendEmailClient, 'sendEmail'>

const ROLE_ARN = /^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_-]{1,64}$/

/**
 * The outbox worker's feed video sweep. Off unless the worker task has FEED_VIDEO_CONVERSION_ENABLED=true and the same
 * MediaConvert role and media bucket the course video sweep uses (MEDIA_TRANSCODE_ROLE_ARN, AWS_MEDIA_BUCKET).
 */
export function createFeedVideoConversionSweep(environment: Environment = process.env) {
  if (!feedVideoConversionEnabled(environment)) return null
  const roleArn = environment.MEDIA_TRANSCODE_ROLE_ARN?.trim() ?? ''
  const bucket = environment.AWS_MEDIA_BUCKET?.trim() ?? ''
  if (!ROLE_ARN.test(roleArn) || !/^[a-z0-9.-]{3,63}$/.test(bucket)) return null
  const client = new MediaConvertClient({ region: environment.AWS_REGION || 'ap-south-1' })
  const query: Query = async (text, values) => (await databaseQuery<QueryResultRow>(text, values)) as QueryResultRow[]
  const alert = createFeedVideoCapAlert({ query })
  const log = (line: string) => console.info(line)
  // The originals' 7-day keep and delete (video-retention.ts): at most once an hour.
  let nextRetentionAt = 0
  return async () => {
    const result = await runFeedVideoConversionSweep({
      query,
      bucket,
      roleArn,
      createJob: async (job) => {
        const result = await client.send(new CreateJobCommand(job))
        const jobId = result.Job?.Id
        if (!jobId) throw new Error('mediaconvert_job_missing')
        return { jobId }
      },
      getJob: async (jobId) => {
        const { Job: job } = await client.send(new GetJobCommand({ Id: jobId }))
        const durations = (job?.OutputGroupDetails ?? []).flatMap((group) => (group.OutputDetails ?? []).map((detail) => detail.DurationInMs ?? 0))
        return {
          status: job?.Status ?? 'UNKNOWN',
          errorCode: job?.ErrorCode ?? null,
          errorMessage: job?.ErrorMessage ?? null,
          durationMs: durations.length ? Math.max(...durations) : null,
        }
      },
      cancelJob: async (jobId) => { await client.send(new CancelJobCommand({ Id: jobId })) },
      head: headMediaObject,
      readPrefix: readMediaObjectPrefix,
      prepareCdnCopy: (key) => prepareMediaForCdn({ key, contentType: 'video/mp4', skipIfPresent: true }),
      alert,
      log,
    })
    if (Date.now() >= nextRetentionAt) {
      nextRetentionAt = Date.now() + 60 * 60 * 1000
      await runFeedVideoRetentionSweep({ query, head: headMediaObject, readPrefix: readMediaObjectPrefix, deleteObject: deleteMediaObject, log })
    }
    return result
  }
}

/** The owner (operations address) and every platform administrator with an email address, each once. */
export async function feedVideoAlertRecipients(query: Query): Promise<string[]> {
  const rows = await query(
    `select distinct lower(ia.email) as email
       from public.user_roles r
       join public.identity_accounts ia on ia.profile_id = r.user_id
      where r.role::text = 'administrator' and ia.email is not null`,
  )
  const emails = [SUPPORT_OPERATIONS_EMAIL, ...rows.map((row) => String(row.email))]
    .map((email) => email.trim().toLowerCase())
    .filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
  return [...new Set(emails)]
}

/** One email to each recipient; 'sent' when at least one went out (the month's marker is then written). */
export function createFeedVideoCapAlert(input: {
  query: Query
  resend?: Sender | null
  loadApiKey?: () => Promise<string | null>
  siteUrl?: string
}): FeedVideoCapAlert {
  let client: Sender | null | undefined = input.resend
  async function sender() {
    if (client !== undefined) return client
    const key = await (input.loadApiKey ?? loadResendApiKey)()
    if (!key) return null
    client = withEmailSuppression(createResendEmailClient({ apiKey: key }))
    return client
  }
  return async (usage) => {
    const resend = await sender()
    if (!resend) return 'failed'
    const email = renderFeedVideoCapEmail({ ...usage, siteUrl: supportSiteUrl(input.siteUrl) })
    let sent = 0
    const recipients = await feedVideoAlertRecipients(input.query)
    for (const to of recipients) {
      try {
        await resend.sendEmail({
          from: SUPPORT_EMAIL_FROM,
          to,
          subject: email.subject,
          text: email.text,
          html: email.html,
          // Two workers in the same month send each person one email.
          idempotencyKey: `feed-video-cap/${usage.month}/${createHash('sha256').update(to).digest('hex').slice(0, 24)}`,
          tags: [{ name: 'category', value: 'feed_video_cap_alert' }],
        })
        sent += 1
      } catch (error) {
        // The error's name only: never the address.
        console.error('[feed_video_cap_alert_send_failed]', { errorName: error instanceof Error ? error.name : 'unknown' })
      }
    }
    return sent > 0 ? 'sent' : 'failed'
  }
}
