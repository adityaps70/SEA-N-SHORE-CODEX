import { POST_VIDEO_MAX_SECONDS, convertedVideoStoragePath } from './media-policy'

/**
 * iPhone videos in the feed (owner-approved rules, Dec 2026), the database side (migration 0136,
 * public.feed_video_conversions). Every rule here applies only while FEED_VIDEO_CONVERSION_ENABLED is on.
 *
 * - Monthly cap: 300 conversion minutes a calendar month (UTC, as AWS bills) for feed videos, separate from the
 *   240-minute course video cap (public.learning_media_renditions, which nothing here reads or writes). A video counts
 *   from the moment its upload is signed: by the length the device read (3 minutes when it could not read it), then
 *   by the length MediaConvert reports. Reserved uploads that are never posted stop counting after 24 hours.
 * - At most 5 conversions per member per day (India time, the site's day). Discarded uploads do not count.
 * - When the cap is reached, or the member has had 5 today, the upload is refused with words that say MP4 or WebM
 *   up to 100 MB still works.
 *
 * Counts and paths only: never a name, a file name or text.
 */
export type Query = (text: string, values?: readonly unknown[]) => Promise<Array<Record<string, unknown>>>
export type Transaction = <T>(work: (query: Query) => Promise<T>) => Promise<T>

export const FEED_VIDEO_MONTHLY_CONVERSION_MINUTES = 300
export const FEED_VIDEO_DAILY_CONVERSIONS_PER_MEMBER = 5
/** Seconds counted for a video whose length the device could not read (the conversion is cut at 3 minutes). */
export const FEED_VIDEO_UNKNOWN_LENGTH_SECONDS = POST_VIDEO_MAX_SECONDS
export const FEED_VIDEO_RESERVATION_HOURS = 24
/** MediaConvert bills at least 10 seconds per output, so a shorter video counts as 10 seconds against the cap. */
export const FEED_VIDEO_BILLED_MIN_SECONDS = 10
export const FEED_VIDEO_TIME_ZONE = 'Asia/Kolkata'

export const FEED_VIDEO_MONTHLY_CAP_MESSAGE = 'iPhone videos can’t be converted for the rest of this month: the monthly video conversion limit has been reached. You can still post an MP4 or WebM video of up to 100 MB.'
export const FEED_VIDEO_DAILY_LIMIT_MESSAGE = `You can post up to ${FEED_VIDEO_DAILY_CONVERSIONS_PER_MEMBER} iPhone (MOV) videos a day. Try again tomorrow, or post an MP4 or WebM video of up to 100 MB.`
export const FEED_VIDEO_UNAVAILABLE_MESSAGE = 'iPhone videos can’t be posted right now. You can still post an MP4 or WebM video of up to 100 MB.'

const LOCK_KEY = 'feed_video_conversions'

/** Rows that count against the month (and a reservation only while it may still be posted). */
const COUNTED = `(status in ('queued', 'processing', 'ready')
  or (status = 'failed' and job_id is not null)
  or (status = 'reserved' and created_at > now() - make_interval(hours => ${FEED_VIDEO_RESERVATION_HOURS})))`

/** Seconds a row counts for: what MediaConvert reported, else what the device read, else 3 minutes. */
export const FEED_VIDEO_COUNTED_SECONDS_SQL = `greatest(${FEED_VIDEO_BILLED_MIN_SECONDS}, coalesce(output_seconds, expected_seconds, ${FEED_VIDEO_UNKNOWN_LENGTH_SECONDS}))`
const COUNTED_SECONDS = FEED_VIDEO_COUNTED_SECONDS_SQL

export const MONTH_START_SQL = `date_trunc('month', now(), 'UTC')`

/** Whole seconds to count for what the device read: 1 to 180 (longer videos are refused, and cut at 3 minutes). */
export function countedSeconds(durationSeconds: number | null | undefined): number | null {
  if (durationSeconds == null || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return null
  return Math.min(POST_VIDEO_MAX_SECONDS, Math.max(FEED_VIDEO_BILLED_MIN_SECONDS, Math.ceil(durationSeconds)))
}

export async function feedVideoMonthSeconds(query: Query): Promise<number> {
  const [row] = await query(
    `select coalesce(sum(${COUNTED_SECONDS}), 0)::int as seconds
       from public.feed_video_conversions
      where created_at >= ${MONTH_START_SQL} and ${COUNTED}`,
  )
  return Number(row?.seconds ?? 0)
}

export type FeedVideoReservation = {
  profileId: string
  postId: string
  sourcePath: string
  sourceBytes: number
  video?: { durationSeconds: number | null; width: number | null; height: number | null }
}

export type FeedVideoReservationResult = { ok: true } | { ok: false; error: string; reason: 'monthly_cap' | 'daily_limit' | 'unavailable' }

/**
 * Before an iPhone video's upload is signed: refuses it when the member has had 5 today or the month's minutes would
 * pass 300, and otherwise keeps a reserved row (one transaction under one lock, so two uploads at once cannot both
 * take the last minutes). Any database problem (the table not there yet included) refuses the upload.
 */
export async function reserveFeedVideoConversion(transaction: Transaction, input: FeedVideoReservation): Promise<FeedVideoReservationResult> {
  const outputPath = convertedVideoStoragePath(input.sourcePath)
  if (!outputPath) return { ok: false, error: FEED_VIDEO_UNAVAILABLE_MESSAGE, reason: 'unavailable' }
  const seconds = countedSeconds(input.video?.durationSeconds)
  try {
    return await transaction(async (query) => {
      await query(`select pg_advisory_xact_lock(hashtext($1))`, [LOCK_KEY])
      const [today] = await query(
        `select count(*)::int as count
           from public.feed_video_conversions
          where profile_id = $1
            and status <> 'abandoned'
            and created_at >= (date_trunc('day', now() at time zone '${FEED_VIDEO_TIME_ZONE}') at time zone '${FEED_VIDEO_TIME_ZONE}')`,
        [input.profileId],
      )
      if (Number(today?.count ?? 0) >= FEED_VIDEO_DAILY_CONVERSIONS_PER_MEMBER) {
        return { ok: false, error: FEED_VIDEO_DAILY_LIMIT_MESSAGE, reason: 'daily_limit' } as const
      }
      const used = await feedVideoMonthSeconds(query)
      if (used + (seconds ?? FEED_VIDEO_UNKNOWN_LENGTH_SECONDS) > FEED_VIDEO_MONTHLY_CONVERSION_MINUTES * 60) {
        return { ok: false, error: FEED_VIDEO_MONTHLY_CAP_MESSAGE, reason: 'monthly_cap' } as const
      }
      await query(
        `insert into public.feed_video_conversions
           (source_path, output_path, profile_id, post_id, source_bytes, expected_seconds, display_width, display_height)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [input.sourcePath, outputPath, input.profileId, input.postId, input.sourceBytes, seconds, input.video?.width ?? null, input.video?.height ?? null],
      )
      return { ok: true } as const
    })
  } catch (error) {
    console.error('[feed_video_reserve_failed]', { errorName: error instanceof Error ? error.name : 'unknown' })
    return { ok: false, error: FEED_VIDEO_UNAVAILABLE_MESSAGE, reason: 'unavailable' }
  }
}

/** The post is being saved (same transaction): its reserved iPhone video joins the conversion queue. */
export async function queueFeedVideoConversion(query: Query, input: { profileId: string; postId: string; sourcePath: string }): Promise<boolean> {
  const rows = await query(
    `update public.feed_video_conversions
        set status = 'queued', queued_at = now(), updated_at = now()
      where source_path = $1 and profile_id = $2 and post_id = $3 and status = 'reserved'
      returning source_path`,
    [input.sourcePath, input.profileId, input.postId],
  )
  return rows.length === 1
}

/** The member took the upload out before posting: it no longer counts (best effort). */
export async function abandonFeedVideoUpload(query: Query, input: { profileId: string; sourcePath: string }): Promise<void> {
  await query(
    `update public.feed_video_conversions set status = 'abandoned', updated_at = now()
      where source_path = $1 and profile_id = $2 and status = 'reserved'`,
    [input.sourcePath, input.profileId],
  )
}

export type FeedVideoConversionState = 'preparing' | 'failed'

/**
 * Of these post video paths, the ones still being converted or whose conversion failed. Empty when there are none,
 * and when the table is not there yet or the read fails (the feed then shows videos as it always has).
 */
export async function feedVideoConversionStates(query: Query, outputPaths: string[]): Promise<Map<string, FeedVideoConversionState>> {
  const paths = [...new Set(outputPaths.filter((path) => /\.mp4$/i.test(path)))]
  if (!paths.length) return new Map()
  try {
    const rows = await query(
      `select output_path, status from public.feed_video_conversions
        where output_path = any($1::text[]) and status in ('reserved', 'queued', 'processing', 'failed', 'abandoned')`,
      [paths],
    )
    return new Map(rows.map((row) => [String(row.output_path), row.status === 'failed' || row.status === 'abandoned' ? 'failed' : 'preparing'] as const))
  } catch {
    return new Map()
  }
}
