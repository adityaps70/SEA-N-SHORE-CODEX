import { POST_VIDEO_MAX_SECONDS } from './media-policy'
import {
  buildFeedVideoJob,
  checkConvertedFeedVideo,
  type FeedVideoJob,
} from './video-conversion-job'
import {
  FEED_VIDEO_MONTHLY_CONVERSION_MINUTES,
  FEED_VIDEO_BILLED_MIN_SECONDS,
  FEED_VIDEO_COUNTED_SECONDS_SQL,
  FEED_VIDEO_UNKNOWN_LENGTH_SECONDS,
  MONTH_START_SQL,
  feedVideoMonthSeconds,
  type Query,
} from './video-conversions'

/**
 * iPhone videos in the feed: the outbox worker's conversion sweep (once a minute, beside the course video sweep in
 * src/features/learning/media-transcode-worker.ts, with the same MediaConvert role, queue and polling).
 *
 * 1. Stuck: a video still queued or converting 30 minutes after it was posted counts as failed (its job is cancelled
 *    when it has one). The post then shows the member that the video could not be prepared and what to do.
 * 2. Running jobs are polled. A finished one is checked (the MP4 exists and its own header gives the length MediaConvert
 *    reported and the device read) and given its CDN copy before the post shows it; a job that failed for want of an
 *    audio track is tried once more without audio; any other failure fails the video.
 * 3. Queued videos start, two at a time, while the month's started minutes stay within the 300-minute cap. A video
 *    whose post was deleted is not converted.
 * 4. Each member whose video failed (any of the above, stuck included) gets one in-app notice for it (type
 *    'feed_video_failed', migration 0137; nothing is written until that type exists). It opens the post.
 * 5. At 80% of the month's 300 minutes the owner and the platform administrators are emailed, once a month.
 * Logs counts and codes only.
 */
export const FEED_VIDEO_STUCK_MINUTES = 30
export const FEED_VIDEO_MAX_RUNNING = 2
export const FEED_VIDEO_MAX_ATTEMPTS = 2
export const FEED_VIDEO_ALERT_PERCENT = 80
export const FEED_VIDEO_ALERT_ACTION = 'feed_video.conversion_cap_alerted'

export type FeedVideoSweepDeps = {
  query: Query
  bucket: string
  roleArn: string
  createJob: (job: FeedVideoJob) => Promise<{ jobId: string }>
  getJob: (jobId: string) => Promise<{ status: string; errorCode?: number | null; errorMessage?: string | null; durationMs?: number | null }>
  cancelJob?: (jobId: string) => Promise<void>
  head: (key: string) => Promise<{ contentLength: number | null }>
  readPrefix: (key: string, bytes: number) => Promise<Uint8Array>
  /** The CDN copy every feed video gets before it is shown (prepareMediaForCdn). */
  prepareCdnCopy: (key: string) => Promise<void>
  /** The 80% email; left out, no email is sent. */
  alert?: FeedVideoCapAlert
  log: (line: string) => void
}

export type FeedVideoCapAlert = (usage: { month: string; minutes: number; capMinutes: number; percent: number }) => Promise<'sent' | 'failed'>

function safeCode(value: unknown): string {
  const text = String(value ?? 'unknown').replace(/[^A-Za-z0-9_.:-]/g, '_')
  return text.slice(0, 120) || 'unknown'
}

async function fail(deps: FeedVideoSweepDeps, sourcePath: string, code: string, extra = '') {
  await deps.query(
    `update public.feed_video_conversions
        set status = 'failed', error_code = $2, finished_at = now(), updated_at = now() ${extra}
      where source_path = $1 and status in ('queued', 'processing')`,
    [sourcePath, safeCode(code)],
  )
}

export async function runFeedVideoConversionSweep(deps: FeedVideoSweepDeps) {
  const counts = { timedOut: 0, completed: 0, failed: 0, started: 0, skipped: 0, notified: 0 }

  // 1. Stuck for more than 30 minutes since it was posted: failed.
  const stuck = await deps.query(
    `update public.feed_video_conversions
        set status = 'failed', error_code = 'timed_out', finished_at = now(), updated_at = now()
      where status in ('queued', 'processing') and queued_at < now() - make_interval(mins => ${FEED_VIDEO_STUCK_MINUTES})
      returning job_id`,
  )
  counts.timedOut = stuck.length
  for (const row of stuck) {
    if (row.job_id && deps.cancelJob) await deps.cancelJob(String(row.job_id)).catch(() => undefined)
  }

  // 2. Poll running jobs.
  const processing = await deps.query(
    `select source_path, output_path, job_id, expected_seconds, attempts
       from public.feed_video_conversions where status = 'processing' order by started_at limit 10`,
  )
  for (const row of processing) {
    const sourcePath = String(row.source_path)
    const outputPath = String(row.output_path)
    const jobId = String(row.job_id ?? '')
    if (!jobId) continue
    const job = await deps.getJob(jobId)
    if (job.status === 'COMPLETE') {
      const check = await checkConvertedFeedVideo(deps, {
        outputPath,
        reportedMs: job.durationMs ?? null,
        expectedSeconds: row.expected_seconds == null ? null : Number(row.expected_seconds),
      })
      if (!check.ok) {
        await fail(deps, sourcePath, check.code)
        counts.failed += 1
        continue
      }
      try {
        await deps.prepareCdnCopy(outputPath)
      } catch (error) {
        await fail(deps, sourcePath, `cdn_copy_${safeCode((error as { name?: string } | null)?.name ?? 'failed')}`)
        counts.failed += 1
        continue
      }
      await deps.query(
        `update public.feed_video_conversions
            set status = 'ready', output_seconds = $2, error_code = null, finished_at = now(), checked_at = now(), updated_at = now()
          where source_path = $1 and job_id = $3 and status = 'processing'`,
        [sourcePath, Math.min(POST_VIDEO_MAX_SECONDS, Math.max(0, Math.round(check.seconds))), jobId],
      )
      counts.completed += 1
    } else if (job.status === 'ERROR' || job.status === 'CANCELED') {
      const noAudio = job.status === 'ERROR' && /audio/i.test(job.errorMessage ?? '')
      const code = noAudio ? 'no_audio' : safeCode(job.errorCode ?? job.status)
      await deps.query(
        `update public.feed_video_conversions
            set status = case when $2 = 'no_audio' and attempts < ${FEED_VIDEO_MAX_ATTEMPTS} then 'queued' else 'failed' end,
                finished_at = case when $2 = 'no_audio' and attempts < ${FEED_VIDEO_MAX_ATTEMPTS} then null else now() end,
                error_code = $2, updated_at = now()
          where source_path = $1 and job_id = $3 and status = 'processing'`,
        [sourcePath, code, jobId],
      )
      counts.failed += 1
    }
  }

  // 3. Start queued videos within the month's minutes.
  const [running] = await deps.query(`select count(*)::int as count from public.feed_video_conversions where status = 'processing'`)
  const slots = Math.max(0, FEED_VIDEO_MAX_RUNNING - Number(running?.count ?? 0))
  if (slots > 0) {
    const queued = await deps.query(
      `select source_path, output_path, profile_id, post_id, expected_seconds, display_width, display_height, error_code, attempts
         from public.feed_video_conversions where status = 'queued' order by queued_at limit $1`,
      [slots],
    )
    for (const row of queued) {
      const sourcePath = String(row.source_path)
      const [post] = await deps.query(
        `select exists (
           select 1 from public.posts p join public.post_media m on m.post_id = p.id
            where p.id = $1 and p.deleted_at is null and m.storage_path = $2
         ) as live`,
        [row.post_id, row.output_path],
      )
      if (!post?.live) {
        await deps.query(`update public.feed_video_conversions set status = 'abandoned', updated_at = now() where source_path = $1 and status = 'queued'`, [sourcePath])
        counts.skipped += 1
        continue
      }
      const [started] = await deps.query(
        `select coalesce(sum(${FEED_VIDEO_COUNTED_SECONDS_SQL}), 0)::int as seconds
           from public.feed_video_conversions where started_at >= ${MONTH_START_SQL} and source_path <> $1`,
        [sourcePath],
      )
      const thisVideo = row.expected_seconds == null ? FEED_VIDEO_UNKNOWN_LENGTH_SECONDS : Math.max(FEED_VIDEO_BILLED_MIN_SECONDS, Number(row.expected_seconds))
      if (Number(started?.seconds ?? 0) + thisVideo > FEED_VIDEO_MONTHLY_CONVERSION_MINUTES * 60) {
        await fail(deps, sourcePath, 'monthly_cap')
        counts.failed += 1
        continue
      }
      try {
        const job = buildFeedVideoJob({
          bucket: deps.bucket,
          sourcePath,
          outputPath: String(row.output_path),
          roleArn: deps.roleArn,
          withAudio: row.error_code !== 'no_audio',
          display: {
            width: row.display_width == null ? null : Number(row.display_width),
            height: row.display_height == null ? null : Number(row.display_height),
          },
        })
        const { jobId } = await deps.createJob(job)
        await deps.query(
          `update public.feed_video_conversions
              set status = 'processing', job_id = $2, attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
            where source_path = $1 and status = 'queued'`,
          [sourcePath, jobId],
        )
        counts.started += 1
      } catch (error) {
        await fail(deps, sourcePath, (error as { name?: string } | null)?.name ?? 'create_failed', ', attempts = attempts + 1')
        counts.failed += 1
      }
    }
  }

  // 4. Tell each member whose video failed, once per video.
  counts.notified = await notifyFailedFeedVideos(deps.query)

  // 5. The 80% email, once a month.
  const alert = deps.alert ? await alertAtEightyPercent(deps.query, deps.alert) : 'off'

  if (counts.timedOut || counts.completed || counts.failed || counts.started || counts.skipped || counts.notified || alert === 'sent' || alert === 'failed') {
    deps.log(`FEED_VIDEO_CONVERSION_SWEEP started=${counts.started} completed=${counts.completed} failed=${counts.failed} timed_out=${counts.timedOut} skipped=${counts.skipped} notified=${counts.notified} alert=${alert}`)
  }
  return { ...counts, alert }
}

export const FEED_VIDEO_FAILED_NOTIFICATION_TYPE = 'feed_video_failed'

/** Whether migration 0137 has added the notice's type (the notice is written only once it has). */
async function failedNoticeTypeExists(query: Query) {
  const [row] = await query(
    `select exists (
       select 1 from pg_catalog.pg_enum e
         join pg_catalog.pg_type t on t.oid = e.enumtypid
         join pg_catalog.pg_namespace n on n.oid = t.typnamespace
        where n.nspname = 'public' and t.typname = 'network_notification_type' and e.enumlabel = $1
     ) as present`,
    [FEED_VIDEO_FAILED_NOTIFICATION_TYPE],
  )
  return row?.present === true
}

/**
 * One in-app notice per failed video, to the member who posted it (only while the post is live), in one statement:
 * the video is marked as told and the notice written together, so it is never sent twice, even if the member deletes
 * the notice. The notice has no actor; it opens the post. Push: the app's push kinds (messages, connection requests,
 * comments, mentions) do not include this kind of notice, so it stays in the app's and website's notifications.
 */
export async function notifyFailedFeedVideos(query: Query, limit = 20): Promise<number> {
  if (!await failedNoticeTypeExists(query)) return 0
  const rows = await query(
    `with due as (
       update public.feed_video_conversions told
          set failure_notified_at = now(), updated_at = now()
        where told.source_path in (
          select failed.source_path
            from public.feed_video_conversions failed
            join public.posts post on post.id = failed.post_id and post.author_id = failed.profile_id and post.deleted_at is null
           where failed.status = 'failed' and failed.failure_notified_at is null
           order by failed.finished_at nulls first
           limit $1
           for update of failed skip locked
        )
        returning told.profile_id, told.post_id, told.source_path
     )
     insert into public.notifications (recipient_id, actor_id, notification_type, post_id, dedupe_key)
     select due.profile_id, null, '${FEED_VIDEO_FAILED_NOTIFICATION_TYPE}'::public.network_notification_type, due.post_id,
            'feed_video_failed:' || md5(due.source_path)
       from due
     on conflict (recipient_id, dedupe_key) where dedupe_key is not null do nothing
     returning id`,
    [limit],
  )
  return rows.length
}

/** 'YYYY-MM' of the current UTC month (the audit marker's id). */
export function monthKey(now = new Date()) {
  return now.toISOString().slice(0, 7)
}

/**
 * When the month's counted minutes (signed, posted, converting and converted videos) reach 80% of 300, emails once
 * for that month: the marker is an audit_events row (no actor) written only after a send went out.
 */
export async function alertAtEightyPercent(query: Query, send: FeedVideoCapAlert, now = new Date()): Promise<'below' | 'already_sent' | 'sent' | 'failed'> {
  const seconds = await feedVideoMonthSeconds(query)
  const capSeconds = FEED_VIDEO_MONTHLY_CONVERSION_MINUTES * 60
  if (seconds * 100 < capSeconds * FEED_VIDEO_ALERT_PERCENT) return 'below'
  const month = monthKey(now)
  const [marker] = await query(
    `select exists (select 1 from public.audit_events where action = $1 and target_id = $2) as sent`,
    [FEED_VIDEO_ALERT_ACTION, month],
  )
  if (marker?.sent === true) return 'already_sent'
  const minutes = Math.ceil(seconds / 60)
  const percent = Math.floor((seconds * 100) / capSeconds)
  const result = await send({ month, minutes, capMinutes: FEED_VIDEO_MONTHLY_CONVERSION_MINUTES, percent })
  if (result !== 'sent') return 'failed'
  await query(
    `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
     values (null, $1, 'feed_video_conversions', $2, $3::jsonb)`,
    [FEED_VIDEO_ALERT_ACTION, month, JSON.stringify({ minutes, capMinutes: FEED_VIDEO_MONTHLY_CONVERSION_MINUTES, percent })],
  )
  return 'sent'
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/** Counts and a link only. */
export function renderFeedVideoCapEmail(input: { minutes: number; capMinutes: number; percent: number; siteUrl: string }) {
  const link = `${input.siteUrl}/admin`
  const subject = `Feed video conversions: ${input.percent}% of this month's ${input.capMinutes} minutes used`
  const lines = [
    `Members have used ${input.minutes} of this month's ${input.capMinutes} iPhone video conversion minutes (${input.percent}%).`,
    `When all ${input.capMinutes} minutes are used, members can't post iPhone (MOV) videos until next month; MP4 and WebM videos up to 100 MB still work. Course videos have their own separate limit and are not affected.`,
    `The limit is set in the code (FEED_VIDEO_MONTHLY_CONVERSION_MINUTES); switching iPhone videos off is FEED_VIDEO_CONVERSION_ENABLED.`,
    'You get this email once a month, at 80%.',
  ]
  const html = lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n') + `\n<p><a href="${escapeHtml(link)}">Open Admin</a></p>`
  return { subject, text: `${lines.join('\n\n')}\n\nAdmin: ${link}`, html }
}
