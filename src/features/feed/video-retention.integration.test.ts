import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { feedVideoMonthSeconds, type Query } from './video-conversions'
import { runFeedVideoRetentionSweep, type FeedVideoRetentionDeps } from './video-retention'

/**
 * iPhone videos in the feed: the original upload is kept for 7 days and deleted only after its converted MP4 was
 * checked, and checks again right before the delete. Real schema (PGlite); placeholder data only.
 */
let db: TestDatabase
const query: Query = (text, values) => db.query(text, values)
let profileId = ''

/** A minimal MP4 header (ftyp, moov › mvhd version 0) with the given length. */
function mp4Header(seconds: number) {
  const mvhd = new Uint8Array(108)
  const view = new DataView(mvhd.buffer)
  view.setUint32(0, 108)
  mvhd.set([...'mvhd'].map((c) => c.charCodeAt(0)), 4)
  view.setUint32(20, 1000)
  view.setUint32(24, Math.round(seconds * 1000))
  const moov = new Uint8Array(8 + mvhd.length)
  new DataView(moov.buffer).setUint32(0, moov.length)
  moov.set([...'moov'].map((c) => c.charCodeAt(0)), 4)
  moov.set(mvhd, 8)
  return moov
}

async function conversion(options: { daysAgo: number; status?: string; checked?: boolean; outputSeconds?: number | null; hoursAgo?: number }) {
  const postId = crypto.randomUUID()
  const object = crypto.randomUUID()
  const sourcePath = `${profileId}/${postId}/${object}.mov`
  await db.query(
    `insert into public.feed_video_conversions
       (source_path, output_path, profile_id, post_id, source_bytes, expected_seconds, status, output_seconds, checked_at, created_at, queued_at)
     values ($1, $2, $3, $4, 1024, 60, $5, $6, case when $7 then now() end,
             now() - make_interval(days => $8::int, hours => $9::int), now())`,
    [sourcePath, sourcePath.replace(/\.mov$/, '.mp4'), profileId, postId, options.status ?? 'ready', options.outputSeconds === undefined ? 60 : options.outputSeconds, options.checked ?? true, options.daysAgo, options.hoursAgo ?? 0],
  )
  return sourcePath
}

async function row(sourcePath: string) {
  const [found] = await db.query(`select * from public.feed_video_conversions where source_path = $1`, [sourcePath])
  return found!
}

function deps(overrides: Partial<FeedVideoRetentionDeps> = {}) {
  return {
    query,
    head: vi.fn(async () => ({ contentLength: 5_000_000 })),
    readPrefix: vi.fn(async () => mp4Header(60)),
    deleteObject: vi.fn(async () => undefined),
    log: vi.fn(),
    ...overrides,
  } satisfies FeedVideoRetentionDeps
}

beforeAll(async () => {
  db = await createTestDatabase()
  const [profile] = await db.query(`insert into public.profiles (id, full_name, slug) values (gen_random_uuid(), 'Placeholder Member', 'retention-member') returning id`)
  profileId = String(profile!.id)
}, 180_000)
afterAll(async () => { await db?.close() })
beforeEach(async () => { await db.query(`delete from public.feed_video_conversions`) })

describe('the iPhone video original', () => {
  it('is kept for 7 days, then deleted after the MP4 checks out again', async () => {
    const young = await conversion({ daysAgo: 6, hoursAgo: 23 })
    const old = await conversion({ daysAgo: 7, hoursAgo: 1 })
    const sweep = deps()
    expect(await runFeedVideoRetentionSweep(sweep)).toMatchObject({ deleted: 1, kept: 0 })
    expect(sweep.head).toHaveBeenCalledWith(old.replace(/\.mov$/, '.mp4'))
    expect(sweep.deleteObject).toHaveBeenCalledTimes(1)
    expect(sweep.deleteObject).toHaveBeenCalledWith(old)
    expect((await row(old)).original_deleted_at).not.toBeNull()
    expect((await row(young)).original_deleted_at).toBeNull()
    // Done once: the next sweep leaves it.
    const again = deps()
    await runFeedVideoRetentionSweep(again)
    expect(again.deleteObject).not.toHaveBeenCalled()
  })

  it('is kept when the MP4 has gone missing or no longer has the checked length', async () => {
    const missing = await conversion({ daysAgo: 8 })
    const gone = deps({ head: vi.fn(async () => { throw new Error('NotFound') }) })
    expect(await runFeedVideoRetentionSweep(gone)).toMatchObject({ deleted: 0, kept: 1 })
    expect(gone.deleteObject).not.toHaveBeenCalled()
    expect(gone.log).toHaveBeenCalledWith(expect.stringContaining('kept_codes=output_missing'))
    expect((await row(missing)).original_deleted_at).toBeNull()

    const short = deps({ readPrefix: vi.fn(async () => mp4Header(12)) })
    expect(await runFeedVideoRetentionSweep(short)).toMatchObject({ deleted: 0, kept: 1 })
    expect(short.deleteObject).not.toHaveBeenCalled()
  })

  it('is kept for a conversion that failed, is still running, was never checked or never posted', async () => {
    await conversion({ daysAgo: 9, status: 'failed', checked: false, outputSeconds: null })
    await conversion({ daysAgo: 9, status: 'processing', checked: false, outputSeconds: null })
    await conversion({ daysAgo: 9, status: 'ready', checked: false })
    await conversion({ daysAgo: 9, status: 'abandoned', checked: false, outputSeconds: null })
    const sweep = deps()
    expect(await runFeedVideoRetentionSweep(sweep)).toMatchObject({ deleted: 0 })
    expect(sweep.deleteObject).not.toHaveBeenCalled()
  })

  it('is kept when the delete itself fails, and tried again next time', async () => {
    const old = await conversion({ daysAgo: 10 })
    const failing = deps({ deleteObject: vi.fn(async () => { throw Object.assign(new Error('denied'), { name: 'AccessDenied' }) }) })
    expect(await runFeedVideoRetentionSweep(failing)).toMatchObject({ deleted: 0, kept: 1 })
    expect((await row(old)).original_deleted_at).toBeNull()
    expect(await runFeedVideoRetentionSweep(deps())).toMatchObject({ deleted: 1 })
  })
})

describe('an upload signed but never posted', () => {
  it('stops being a reservation after 24 hours and its file is left alone', async () => {
    const stale = await conversion({ daysAgo: 1, hoursAgo: 1, status: 'reserved', checked: false, outputSeconds: null })
    const fresh = await conversion({ daysAgo: 0, hoursAgo: 2, status: 'reserved', checked: false, outputSeconds: null })
    const sweep = deps()
    expect(await runFeedVideoRetentionSweep(sweep)).toMatchObject({ abandoned: 1 })
    expect((await row(stale)).status).toBe('abandoned')
    expect((await row(fresh)).status).toBe('reserved')
    expect(sweep.deleteObject).not.toHaveBeenCalled()
    expect(await feedVideoMonthSeconds(query)).toBeLessThanOrEqual(60)
  })
})
