import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Migrations 0136 and 0137 (iPhone videos in the feed) against every migration (PGlite): the table and its rules, and the
 * failed-video notification type. Placeholder data only.
 */
let db: TestDatabase
let profileId = ''
const POST = '22222222-2222-4222-8222-222222222222'
const OBJECT = '33333333-3333-4333-8333-333333333333'

beforeAll(async () => {
  db = await createTestDatabase()
  const [row] = await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder Member') returning id`)
  profileId = String(row!.id)
}, 120_000)
afterAll(async () => { await db?.close() })

const insert = (overrides: Record<string, unknown> = {}) => {
  const source = `${profileId}/${POST}/${OBJECT}.mov`
  const row = { source_path: source, output_path: source.replace(/\.mov$/, '.mp4'), source_bytes: 1024, status: 'reserved', ...overrides }
  return db.query(
    `insert into public.feed_video_conversions (source_path, output_path, profile_id, post_id, source_bytes, status)
     values ($1, $2, $3, $4, $5, $6) returning *`,
    [row.source_path, row.output_path, profileId, POST, row.source_bytes, row.status],
  )
}

describe('migration 0136: feed_video_conversions', () => {
  it('stores a reserved upload with safe defaults', async () => {
    const [row] = await insert()
    expect(row).toMatchObject({ status: 'reserved', attempts: 0, job_id: null, checked_at: null, original_deleted_at: null, failure_notified_at: null })
    await db.query(`delete from public.feed_video_conversions`)
  })

  it('refuses a path that is not a member’s .mov, an output that is not its .mp4, a bad status or over 200 MB', async () => {
    await expect(insert({ source_path: `learning/${POST}/${OBJECT}.mov` })).rejects.toThrow()
    await expect(insert({ output_path: `${profileId}/${POST}/${OBJECT}.webm` })).rejects.toThrow()
    await expect(insert({ status: 'done' })).rejects.toThrow()
    await expect(insert({ source_bytes: 200 * 1024 * 1024 + 1 })).rejects.toThrow()
  })

  it('leaves the course video renditions table as it was', async () => {
    const [row] = await db.query(`select to_regclass('public.learning_media_renditions') is not null as present`)
    expect(row?.present).toBe(true)
  })
})

describe('migration 0137: the feed_video_failed notification type', () => {
  const sql = readFileSync('infra/aws/database/migrations/0137_feed_video_failed_notification_type.sql', 'utf8')
  const code = sql.split('\n').filter((line) => !line.startsWith('--') && line.trim()).join('\n')

  it('only adds the enum value, idempotently, and is plain ASCII for the Data API runner', () => {
    expect(code).toBe("alter type public.network_notification_type add value if not exists 'feed_video_failed';")
    expect(/^[\x00-\x7F]*$/.test(sql)).toBe(true)
  })

  it('is not used by 0136, so both can run in one migrate arm', () => {
    expect(readFileSync('infra/aws/database/migrations/0136_feed_video_conversions.sql', 'utf8')).not.toContain('feed_video_failed')
  })

  it('lets a notification of that type be written', async () => {
    const [row] = await db.query(
      `insert into public.notifications (recipient_id, actor_id, notification_type, post_id, dedupe_key)
       values ($1, null, 'feed_video_failed', null, 'feed_video_failed:placeholder') returning notification_type`,
      [profileId],
    )
    expect(row?.notification_type).toBe('feed_video_failed')
    await db.query(`delete from public.notifications where dedupe_key = 'feed_video_failed:placeholder'`)
  })
})
