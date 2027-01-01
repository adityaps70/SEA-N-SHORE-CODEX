import { checkConvertedFeedVideo } from './video-conversion-job'
import { FEED_VIDEO_RESERVATION_HOURS, type Query } from './video-conversions'

/**
 * iPhone videos in the feed: what happens to the uploaded original (owner rule, Dec 2026).
 *
 * - The original (`.mov`) is kept for 7 days after it was uploaded.
 * - After that it is deleted only when its converted MP4 was checked when it was made (it exists and is as long as
 *   expected) AND passes the same check again right before the delete. Anything else keeps the original: a failed or
 *   stuck conversion, a video whose post was deleted, an MP4 that has gone missing or no longer reads right.
 * - An upload that was signed but never posted within 24 hours stops being a reservation ('abandoned'). Its file is
 *   left where it is, as for any other upload never posted today.
 * The media bucket keeps a deleted object's previous version for 30 days (phase2-hardening.tf), so a deleted original
 * can still be recovered for 30 days.
 * Runs in the outbox worker, at most once an hour, with the conversion sweep. Logs counts and codes only.
 */
export const FEED_VIDEO_ORIGINAL_KEEP_DAYS = 7
export const FEED_VIDEO_RETENTION_BATCH = 25

export type FeedVideoRetentionDeps = {
  query: Query
  head: (key: string) => Promise<{ contentLength: number | null }>
  readPrefix: (key: string, bytes: number) => Promise<Uint8Array>
  deleteObject: (key: string) => Promise<void>
  log: (line: string) => void
}

export async function runFeedVideoRetentionSweep(deps: FeedVideoRetentionDeps) {
  const abandoned = await deps.query(
    `update public.feed_video_conversions set status = 'abandoned', updated_at = now()
      where status = 'reserved' and created_at < now() - make_interval(hours => ${FEED_VIDEO_RESERVATION_HOURS})
      returning source_path`,
  )

  const due = await deps.query(
    `select source_path, output_path, output_seconds
       from public.feed_video_conversions
      where status = 'ready' and checked_at is not null and original_deleted_at is null
        and created_at < now() - make_interval(days => ${FEED_VIDEO_ORIGINAL_KEEP_DAYS})
      order by created_at
      limit ${FEED_VIDEO_RETENTION_BATCH}`,
  )
  let deleted = 0
  let kept = 0
  const keptCodes = new Set<string>()
  for (const row of due) {
    const sourcePath = String(row.source_path)
    const outputSeconds = row.output_seconds == null ? null : Number(row.output_seconds)
    if (!outputSeconds) {
      kept += 1
      keptCodes.add('no_checked_length')
      continue
    }
    const check = await checkConvertedFeedVideo(deps, { outputPath: String(row.output_path), reportedMs: null, expectedSeconds: outputSeconds })
    if (!check.ok) {
      kept += 1
      keptCodes.add(check.code)
      continue
    }
    try {
      await deps.deleteObject(sourcePath)
    } catch (error) {
      kept += 1
      keptCodes.add(`delete_${(error as { name?: string } | null)?.name ?? 'failed'}`.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 60))
      continue
    }
    await deps.query(
      `update public.feed_video_conversions set original_deleted_at = now(), checked_at = now(), updated_at = now()
        where source_path = $1 and status = 'ready' and original_deleted_at is null`,
      [sourcePath],
    )
    deleted += 1
  }

  if (abandoned.length || deleted || kept) {
    deps.log(`FEED_VIDEO_RETENTION_SWEEP deleted=${deleted} kept=${kept} abandoned=${abandoned.length}${keptCodes.size ? ` kept_codes=${[...keptCodes].sort().join(',')}` : ''}`)
  }
  return { deleted, kept, abandoned: abandoned.length }
}
