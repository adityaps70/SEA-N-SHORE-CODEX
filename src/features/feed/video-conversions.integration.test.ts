import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { DEFAULT_MONTHLY_TRANSCODE_MINUTES, runTranscodeSweep } from '@/features/learning/media-renditions'
import { createFeedRepository } from './repository'
import {
  FEED_VIDEO_DAILY_LIMIT_MESSAGE,
  FEED_VIDEO_MONTHLY_CAP_MESSAGE,
  feedVideoConversionStates,
  feedVideoMonthSeconds,
  queueFeedVideoConversion,
  reserveFeedVideoConversion,
  abandonFeedVideoUpload,
  type Query,
  type Transaction,
} from './video-conversions'
import { FEED_VIDEO_ALERT_ACTION, alertAtEightyPercent, notifyFailedFeedVideos, runFeedVideoConversionSweep, type FeedVideoSweepDeps } from './video-conversion-worker'
import { feedVideoAlertRecipients } from './video-conversion-runtime'

/**
 * iPhone videos in the feed, against the real schema (PGlite, every migration including 0136 and 0137): the 5-a-day limit, the
 * separate 300-minute monthly cap (the course cap untouched), the worker's start, check, stuck and failed paths and
 * the 80% email once a month. Placeholder data only.
 */
let db: TestDatabase
const query: Query = (text, values) => db.query(text, values)
const transaction: Transaction = (work) => db.transaction((tx) => work(tx))

let sequence = 0
const uuid = () => crypto.randomUUID()

async function member() {
  sequence += 1
  const [row] = await db.query(
    `insert into public.profiles (id, full_name, slug) values (gen_random_uuid(), 'Placeholder Member', $1) returning id`,
    [`video-member-${sequence}`],
  )
  return String(row!.id)
}

async function livePost(authorId: string, outputPath: string, options: { deleted?: boolean } = {}) {
  const postId = outputPath.split('/')[1]!
  await db.query(
    `insert into public.posts (id, author_id, category, body, post_type, audience, deleted_at, deleted_by, deletion_reason, purge_after)
     values ($1, $2, 'technical_discussion', 'Placeholder post', 'standard', 'members',
             case when $3 then now() end, case when $3 then $2::uuid end, case when $3 then 'author' end, case when $3 then now() + interval '30 days' end)`,
    [postId, authorId, Boolean(options.deleted)],
  )
  await db.query(`insert into public.post_media (post_id, storage_path, mime_type, position) values ($1, $2, 'video/mp4', 0)`, [postId, outputPath])
  return postId
}

function paths(profileId: string, postId = uuid()) {
  const object = uuid()
  return { postId, sourcePath: `${profileId}/${postId}/${object}.mov`, outputPath: `${profileId}/${postId}/${object}.mp4` }
}

async function reserve(profileId: string, seconds: number | null = 60) {
  const p = paths(profileId)
  const result = await reserveFeedVideoConversion(transaction, {
    profileId, postId: p.postId, sourcePath: p.sourcePath, sourceBytes: 1024, video: { durationSeconds: seconds, width: 1080, height: 1920 },
  })
  return { ...p, result }
}

/** Puts a posted (queued) conversion straight into the table, with a live post. */
async function queued(profileId: string, options: { seconds?: number | null; queuedMinutesAgo?: number; deleted?: boolean; status?: string; jobId?: string; startedThisMonth?: boolean } = {}) {
  const p = paths(profileId)
  await livePost(profileId, p.outputPath, { deleted: options.deleted })
  await db.query(
    `insert into public.feed_video_conversions
       (source_path, output_path, profile_id, post_id, source_bytes, expected_seconds, display_width, display_height, status, job_id, queued_at, started_at)
     values ($1, $2, $3, $4, 1024, $5, 1080, 1920, $6, $7, now() - make_interval(mins => $8::int), case when $9 then now() end)`,
    [p.sourcePath, p.outputPath, profileId, p.postId, options.seconds === undefined ? 60 : options.seconds, options.status ?? 'queued', options.jobId ?? null, options.queuedMinutesAgo ?? 1, Boolean(options.startedThisMonth)],
  )
  return p
}

async function row(sourcePath: string) {
  const [found] = await db.query(`select * from public.feed_video_conversions where source_path = $1`, [sourcePath])
  return found!
}

/** A minimal MP4 header: ftyp, then moov › mvhd (version 0) with the given length. */
function mp4Header(seconds: number) {
  const timescale = 1000
  const mvhd = new Uint8Array(108)
  const view = new DataView(mvhd.buffer)
  view.setUint32(0, 108)
  mvhd.set([...'mvhd'].map((c) => c.charCodeAt(0)), 4)
  view.setUint32(20, timescale)
  view.setUint32(24, Math.round(seconds * timescale))
  const moov = new Uint8Array(8 + mvhd.length)
  new DataView(moov.buffer).setUint32(0, moov.length)
  moov.set([...'moov'].map((c) => c.charCodeAt(0)), 4)
  moov.set(mvhd, 8)
  const ftyp = new Uint8Array([0, 0, 0, 16, ...'ftypisom'.split('').map((c) => c.charCodeAt(0)), 0, 0, 2, 0])
  return new Uint8Array([...ftyp, ...moov])
}

function sweepDeps(overrides: Partial<FeedVideoSweepDeps> = {}) {
  const jobs = new Map<string, { status: string; durationMs?: number; errorMessage?: string }>()
  let jobNumber = 0
  const deps: FeedVideoSweepDeps & { jobs: typeof jobs; created: unknown[]; lines: string[] } = {
    jobs,
    created: [],
    lines: [],
    query,
    bucket: 'placeholder-media-bucket',
    roleArn: 'arn:aws:iam::123456789012:role/placeholder-mediaconvert',
    createJob: vi.fn(async (job) => {
      jobNumber += 1
      const jobId = `job-${sequence}-${jobNumber}`
      deps.created.push(job)
      jobs.set(jobId, { status: 'PROGRESSING' })
      return { jobId }
    }),
    getJob: vi.fn(async (jobId: string) => jobs.get(jobId) ?? { status: 'UNKNOWN' }),
    cancelJob: vi.fn(async () => undefined),
    head: vi.fn(async () => ({ contentLength: 4_000_000 })),
    readPrefix: vi.fn(async () => mp4Header(60)),
    prepareCdnCopy: vi.fn(async () => undefined),
    log: (line: string) => { deps.lines.push(line) },
    ...overrides,
  }
  return deps
}

beforeAll(async () => {
  db = await createTestDatabase()
}, 180_000)
afterAll(async () => { await db?.close() })
beforeEach(async () => {
  await db.query(`delete from public.feed_video_conversions`)
  await db.query(`delete from public.notifications where notification_type::text = 'feed_video_failed'`)
  await db.query(`delete from public.audit_events where action = $1`, [FEED_VIDEO_ALERT_ACTION])
})

describe('the 5 conversions a member a day', () => {
  it('reserves 5 and refuses the 6th with a clear message; other members are not affected', async () => {
    const profileId = await member()
    for (let n = 0; n < 5; n += 1) expect((await reserve(profileId)).result).toEqual({ ok: true })
    expect((await reserve(profileId)).result).toEqual({ ok: false, error: FEED_VIDEO_DAILY_LIMIT_MESSAGE, reason: 'daily_limit' })
    expect(FEED_VIDEO_DAILY_LIMIT_MESSAGE).toBe('You can post up to 5 iPhone (MOV) videos a day. Try again tomorrow, or post an MP4 or WebM video of up to 100 MB.')
    expect((await reserve(await member())).result).toEqual({ ok: true })
  })

  it('does not count an upload the member took out before posting, nor yesterday’s', async () => {
    const profileId = await member()
    const first = await reserve(profileId)
    for (let n = 0; n < 4; n += 1) await reserve(profileId)
    await abandonFeedVideoUpload(query, { profileId, sourcePath: first.sourcePath })
    expect((await reserve(profileId)).result.ok).toBe(true)
    await db.query(`update public.feed_video_conversions set created_at = now() - interval '2 days' where profile_id = $1`, [profileId])
    expect((await reserve(profileId)).result.ok).toBe(true)
  })
})

describe('the separate 300-minute monthly cap', () => {
  it('counts what the device read, 3 minutes when unknown, and refuses past 300 minutes with a clear message', async () => {
    const people = await Promise.all(Array.from({ length: 20 }, () => member()))
    // 19 members × 5 videos × 3 minutes = 285 minutes (unknown lengths count 3 minutes each).
    for (const profileId of people.slice(0, 19)) for (let n = 0; n < 5; n += 1) expect((await reserve(profileId, null)).result.ok).toBe(true)
    expect(await feedVideoMonthSeconds(query)).toBe(285 * 60)
    const last = people[19]!
    for (let n = 0; n < 5; n += 1) expect((await reserve(last, 180)).result.ok).toBe(true)
    expect(await feedVideoMonthSeconds(query)).toBe(300 * 60)
    const refused = await reserve(await member(), 10)
    expect(refused.result).toEqual({ ok: false, error: FEED_VIDEO_MONTHLY_CAP_MESSAGE, reason: 'monthly_cap' })
    expect(FEED_VIDEO_MONTHLY_CAP_MESSAGE).toBe('iPhone videos can’t be converted for the rest of this month: the monthly video conversion limit has been reached. You can still post an MP4 or WebM video of up to 100 MB.')
  })

  it('counts a video shorter than 10 seconds as 10 seconds, as MediaConvert bills it', async () => {
    const profileId = await member()
    await reserve(profileId, 2)
    await reserve(profileId, 9.2)
    await reserve(profileId, 11)
    expect(await feedVideoMonthSeconds(query)).toBe(10 + 10 + 11)
  })

  it('stops counting a reservation never posted after 24 hours, and last month’s videos', async () => {
    const profileId = await member()
    const old = await reserve(profileId, 100)
    await db.query(`update public.feed_video_conversions set created_at = now() - interval '25 hours' where source_path = $1`, [old.sourcePath])
    const posted = await queued(profileId, { seconds: 50 })
    await db.query(`update public.feed_video_conversions set created_at = date_trunc('month', now(), 'UTC') - interval '1 day' where source_path = $1`, [posted.sourcePath])
    // 25 hours ago may still be this month; either way neither counts.
    expect(await feedVideoMonthSeconds(query)).toBe(0)
  })

  it('leaves the course video cap alone: feed minutes never stop course videos, course minutes never stop feed videos', async () => {
    expect(DEFAULT_MONTHLY_TRANSCODE_MINUTES).toBe(240)
    const people = await Promise.all(Array.from({ length: 20 }, () => member()))
    for (const profileId of people) for (let n = 0; n < 5; n += 1) await reserve(profileId, 180)
    const lines: string[] = []
    await runTranscodeSweep({ query, createJob: vi.fn(), getJob: vi.fn(), bucket: 'b', roleArn: 'r', log: (line) => lines.push(line) })
    expect(lines.join('\n')).not.toContain('MEDIA_TRANSCODE_MONTHLY_CAP_REACHED')

    await db.query(`delete from public.feed_video_conversions`)
    await db.query(
      `insert into public.learning_media_renditions (source_path, kind, status, duration_seconds, ready_at)
       values ('learning/placeholder/course_trailer/x.mp4', 'course_trailer', 'ready', $1, now())`,
      [DEFAULT_MONTHLY_TRANSCODE_MINUTES * 60],
    )
    expect((await reserve(await member(), 60)).result).toEqual({ ok: true })
    await db.query(`delete from public.learning_media_renditions`)
  })
})

describe('posting and showing a converting video', () => {
  it('moves the reserved row to the queue with its post, only for its own member and post', async () => {
    const profileId = await member()
    const { sourcePath, postId, outputPath } = await reserve(profileId)
    expect(await queueFeedVideoConversion(query, { profileId: await member(), postId, sourcePath })).toBe(false)
    const repository = createFeedRepository({ query: (text, values) => db.query(text, values) as never })
    expect(await repository.queueVideoConversion(profileId, postId, sourcePath)).toBe(true)
    expect(await repository.queueVideoConversion(profileId, postId, sourcePath)).toBe(false)
    expect(await row(sourcePath)).toMatchObject({ status: 'queued' })
    expect(await feedVideoConversionStates(query, [outputPath, `${profileId}/${postId}/other.mp4`])).toEqual(new Map([[outputPath, 'preparing']]))
  })

  it('reads no state for a normal MP4 and none at all when the table is not there', async () => {
    expect(await feedVideoConversionStates(query, [])).toEqual(new Map())
    expect(await feedVideoConversionStates(async () => { throw new Error('relation does not exist') }, ['a/b/c.mp4'])).toEqual(new Map())
  })
})

describe('the worker’s conversion sweep', () => {
  it('starts a posted video with the iPhone settings, then shows it only after the MP4 is checked and on the CDN', async () => {
    const profileId = await member()
    const video = await queued(profileId, { seconds: 60 })
    const deps = sweepDeps()

    expect(await runFeedVideoConversionSweep(deps)).toMatchObject({ started: 1 })
    const job = deps.created[0] as { Settings: { Inputs: Array<{ FileInput: string; VideoSelector: unknown; InputClippings: unknown }>; OutputGroups: Array<{ OutputGroupSettings: { FileGroupSettings: { Destination: string } } }> } }
    expect(job.Settings.Inputs[0]).toMatchObject({ FileInput: `s3://placeholder-media-bucket/${video.sourcePath}`, VideoSelector: { Rotate: 'AUTO' }, InputClippings: [{ EndTimecode: '00:03:00:00' }] })
    expect(job.Settings.OutputGroups[0]!.OutputGroupSettings.FileGroupSettings.Destination).toBe(`s3://placeholder-media-bucket/${video.outputPath.replace(/\.mp4$/, '')}`)
    expect(await row(video.sourcePath)).toMatchObject({ status: 'processing', attempts: 1 })
    expect(await feedVideoConversionStates(query, [video.outputPath])).toEqual(new Map([[video.outputPath, 'preparing']]))

    const jobId = String((await row(video.sourcePath)).job_id)
    deps.jobs.set(jobId, { status: 'COMPLETE', durationMs: 60_200 })
    expect(await runFeedVideoConversionSweep(deps)).toMatchObject({ completed: 1 })
    expect(deps.head).toHaveBeenCalledWith(video.outputPath)
    expect(deps.prepareCdnCopy).toHaveBeenCalledWith(video.outputPath)
    const ready = await row(video.sourcePath)
    expect(ready).toMatchObject({ status: 'ready', output_seconds: 60, error_code: null })
    expect(ready.checked_at).not.toBeNull()
    expect(await feedVideoConversionStates(query, [video.outputPath])).toEqual(new Map())
  })

  it('fails a video whose MP4 is missing or the wrong length, and never marks it checked', async () => {
    const profileId = await member()
    const missing = await queued(profileId)
    const deps = sweepDeps({ head: vi.fn(async () => { throw new Error('NotFound') }) })
    await runFeedVideoConversionSweep(deps)
    deps.jobs.set(String((await row(missing.sourcePath)).job_id), { status: 'COMPLETE', durationMs: 60_000 })
    await runFeedVideoConversionSweep(deps)
    expect(await row(missing.sourcePath)).toMatchObject({ status: 'failed', error_code: 'output_missing', checked_at: null })
    expect(deps.prepareCdnCopy).not.toHaveBeenCalled()

    const short = await queued(profileId, { seconds: 60 })
    const shortDeps = sweepDeps({ readPrefix: vi.fn(async () => mp4Header(20)) })
    await runFeedVideoConversionSweep(shortDeps)
    shortDeps.jobs.set(String((await row(short.sourcePath)).job_id), { status: 'COMPLETE', durationMs: 20_000 })
    await runFeedVideoConversionSweep(shortDeps)
    expect(await row(short.sourcePath)).toMatchObject({ status: 'failed', error_code: 'duration_mismatch', checked_at: null })
    expect(await feedVideoConversionStates(query, [short.outputPath])).toEqual(new Map([[short.outputPath, 'failed']]))
  })

  it('counts a video stuck for more than 30 minutes as failed and cancels its job; 29 minutes is still converting', async () => {
    const profileId = await member()
    const stuck = await queued(profileId, { status: 'processing', jobId: 'job-stuck', queuedMinutesAgo: 31, startedThisMonth: true })
    const waiting = await queued(profileId, { queuedMinutesAgo: 31 })
    const fine = await queued(profileId, { status: 'processing', jobId: 'job-fine', queuedMinutesAgo: 29, startedThisMonth: true })
    const deps = sweepDeps()
    deps.jobs.set('job-fine', { status: 'PROGRESSING' })
    const result = await runFeedVideoConversionSweep(deps)
    expect(result.timedOut).toBe(2)
    expect(deps.cancelJob).toHaveBeenCalledWith('job-stuck')
    expect(await row(stuck.sourcePath)).toMatchObject({ status: 'failed', error_code: 'timed_out' })
    expect(await row(waiting.sourcePath)).toMatchObject({ status: 'failed', error_code: 'timed_out' })
    expect(await row(fine.sourcePath)).toMatchObject({ status: 'processing' })
    // The member is told on the post itself (PostMedia shows the failed state with what to do).
    expect(await feedVideoConversionStates(query, [stuck.outputPath])).toEqual(new Map([[stuck.outputPath, 'failed']]))
  })

  it('tries once more without audio for a silent video, and fails any other MediaConvert error', async () => {
    const profileId = await member()
    const silent = await queued(profileId)
    const deps = sweepDeps()
    await runFeedVideoConversionSweep(deps)
    deps.jobs.set(String((await row(silent.sourcePath)).job_id), { status: 'ERROR', errorMessage: 'No audio track found' })
    await runFeedVideoConversionSweep(deps)
    const retried = await row(silent.sourcePath)
    expect(retried).toMatchObject({ status: 'processing', attempts: 2 })
    expect((deps.created[1] as { Settings: { Inputs: Array<Record<string, unknown>> } }).Settings.Inputs[0]!.AudioSelectors).toBeUndefined()
    deps.jobs.set(String(retried.job_id), { status: 'ERROR', errorMessage: 'No audio track found' })
    await runFeedVideoConversionSweep(deps)
    expect(await row(silent.sourcePath)).toMatchObject({ status: 'failed', error_code: 'no_audio' })
  })

  it('does not convert a video whose post was deleted', async () => {
    const profileId = await member()
    const gone = await queued(profileId, { deleted: true })
    const deps = sweepDeps()
    expect(await runFeedVideoConversionSweep(deps)).toMatchObject({ started: 0, skipped: 1 })
    expect(deps.createJob).not.toHaveBeenCalled()
    expect(await row(gone.sourcePath)).toMatchObject({ status: 'abandoned' })
  })

  it('starts nothing that would take the month’s started minutes past 300', async () => {
    const profileId = await member()
    // 100 videos of 3 minutes already started this month = 300 minutes.
    for (let n = 0; n < 100; n += 1) {
      const p = paths(profileId)
      await db.query(
        `insert into public.feed_video_conversions (source_path, output_path, profile_id, post_id, source_bytes, status, output_seconds, started_at, job_id, queued_at)
         values ($1, $2, $3, $4, 1, 'ready', 180, now(), 'job', now())`,
        [p.sourcePath, p.outputPath, profileId, p.postId],
      )
    }
    const late = await queued(profileId, { seconds: 10 })
    const deps = sweepDeps()
    await runFeedVideoConversionSweep(deps)
    expect(deps.createJob).not.toHaveBeenCalled()
    expect(await row(late.sourcePath)).toMatchObject({ status: 'failed', error_code: 'monthly_cap' })
  })
})

describe('telling the member their video failed', () => {
  const notices = (profileId: string) => db.query(
    `select notification_type::text as type, post_id, actor_id, dedupe_key from public.notifications where recipient_id = $1 and notification_type::text = 'feed_video_failed'`,
    [profileId],
  )

  it('sends one in-app notice to the author when a video is stuck for more than 30 minutes, and never again', async () => {
    const profileId = await member()
    const stuck = await queued(profileId, { status: 'processing', jobId: 'job-told', queuedMinutesAgo: 45, startedThisMonth: true })
    const deps = sweepDeps()
    expect(await runFeedVideoConversionSweep(deps)).toMatchObject({ timedOut: 1, notified: 1 })
    const [notice] = await notices(profileId)
    expect(notice).toMatchObject({ type: 'feed_video_failed', post_id: stuck.postId, actor_id: null })
    expect(String(notice!.dedupe_key)).toMatch(/^feed_video_failed:[0-9a-f]{32}$/)
    expect((await row(stuck.sourcePath)).failure_notified_at).not.toBeNull()

    expect(await runFeedVideoConversionSweep(deps)).toMatchObject({ notified: 0 })
    // Deleting the notice does not bring it back.
    await db.query(`delete from public.notifications where recipient_id = $1`, [profileId])
    expect(await notifyFailedFeedVideos(query)).toBe(0)
    expect(await notices(profileId)).toHaveLength(0)
  })

  it('sends one when MediaConvert fails a video, to its author only', async () => {
    const profileId = await member()
    const other = await member()
    const video = await queued(profileId)
    const deps = sweepDeps()
    await runFeedVideoConversionSweep(deps)
    deps.jobs.set(String((await row(video.sourcePath)).job_id), { status: 'ERROR', errorMessage: 'Unsupported codec' })
    expect(await runFeedVideoConversionSweep(deps)).toMatchObject({ failed: 1, notified: 1 })
    expect(await notices(profileId)).toHaveLength(1)
    expect(await notices(other)).toHaveLength(0)
  })

  it('sends nothing for a ready or converting video, or a failed one whose post was deleted', async () => {
    const profileId = await member()
    await queued(profileId, { status: 'ready' })
    await queued(profileId, { status: 'processing', jobId: 'job-running', startedThisMonth: true })
    const gone = await queued(profileId, { deleted: true, status: 'failed' })
    expect(await notifyFailedFeedVideos(query)).toBe(0)
    expect(await notices(profileId)).toHaveLength(0)
    expect((await row(gone.sourcePath)).failure_notified_at).toBeNull()
  })
})

describe('the 80% email, once a month', () => {
  it('sends at 80% of 300 minutes (240), not below, and only once in the month', async () => {
    const send = vi.fn(async () => 'sent' as const)
    const profileId = await member()
    const fill = async (seconds: number) => {
      const p = paths(profileId)
      await db.query(
        `insert into public.feed_video_conversions (source_path, output_path, profile_id, post_id, source_bytes, status, output_seconds, queued_at)
         values ($1, $2, $3, $4, 1, 'ready', $5, now())`,
        [p.sourcePath, p.outputPath, profileId, p.postId, seconds],
      )
    }
    for (let n = 0; n < 79; n += 1) await fill(180) // 237 minutes
    expect(await alertAtEightyPercent(query, send)).toBe('below')
    await fill(180) // 240 minutes = 80%
    expect(await alertAtEightyPercent(query, send, new Date('2027-01-15T00:00:00Z'))).toBe('sent')
    expect(send).toHaveBeenCalledWith({ month: '2027-01', minutes: 240, capMinutes: 300, percent: 80 })
    expect(await alertAtEightyPercent(query, send, new Date('2027-01-20T00:00:00Z'))).toBe('already_sent')
    expect(send).toHaveBeenCalledTimes(1)
    // A new month gets its own email.
    expect(await alertAtEightyPercent(query, send, new Date('2027-02-02T00:00:00Z'))).toBe('sent')
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('writes no marker when the email did not go out, so the next sweep tries again', async () => {
    const profileId = await member()
    for (let n = 0; n < 80; n += 1) {
      const p = paths(profileId)
      await db.query(
        `insert into public.feed_video_conversions (source_path, output_path, profile_id, post_id, source_bytes, status, output_seconds, queued_at)
         values ($1, $2, $3, $4, 1, 'ready', 180, now())`,
        [p.sourcePath, p.outputPath, profileId, p.postId],
      )
    }
    const failing = vi.fn(async () => 'failed' as const)
    expect(await alertAtEightyPercent(query, failing)).toBe('failed')
    const send = vi.fn(async () => 'sent' as const)
    expect(await alertAtEightyPercent(query, send)).toBe('sent')
  })

  it('goes to the owner’s operations address and every platform administrator, each once', async () => {
    const admin = await member()
    await db.query(`insert into public.user_roles (user_id, role) values ($1, 'administrator')`, [admin])
    await db.query(`insert into public.identity_accounts (profile_id, provider, provider_subject, email) values ($1, 'cognito', $2, 'admin.one@example.org')`, [admin, `sub-${admin}`])
    const plain = await member()
    await db.query(`insert into public.identity_accounts (profile_id, provider, provider_subject, email) values ($1, 'cognito', $2, 'member@example.org')`, [plain, `sub-${plain}`])
    const recipients = await feedVideoAlertRecipients(query)
    expect(recipients).toContain('admin.one@example.org')
    expect(recipients).not.toContain('member@example.org')
    expect(new Set(recipients).size).toBe(recipients.length)
    expect(recipients.length).toBeGreaterThanOrEqual(2)
  })
})
