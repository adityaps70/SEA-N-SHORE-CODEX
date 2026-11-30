import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createFeedCandidateRepository } from './feed-candidates'

/**
 * "N new posts" (countNewTopPosts) against the real schema (PGlite, every migration). Realtime run 46366630671
 * (seanshore.net): the recipient's page asked for the count 2 s after a connection's new-post hint and got a 200,
 * but no button showed. This pins what the count query answers for that case. Placeholder data only.
 */

let db: TestDatabase
let sequence = 0
const query = <T extends QueryResultRow>(text: string, values?: readonly unknown[]) => db.query(text, values) as Promise<T[]>
const repository = () => createFeedCandidateRepository({ query })

beforeAll(async () => {
  db = await createTestDatabase()
  await db.query(`alter table public.profiles drop constraint if exists profiles_completed_identity_check`)
}, 120_000)

afterAll(async () => {
  await db?.close()
})

async function member() {
  sequence += 1
  const rows = await db.query(
    `insert into public.profiles (id, full_name, slug, onboarding_completed_at) values (gen_random_uuid(), $1, $2, now()) returning id`,
    [`Fixture Member ${sequence}`, `fixture-new-posts-${sequence}`],
  )
  return rows[0]!.id as string
}

async function connect(a: string, b: string) {
  const [low, high] = a < b ? [a, b] : [b, a]
  await db.query(`insert into public.connections (user_low_id, user_high_id, requested_by, status) values ($1, $2, $3, 'accepted'::public.connection_status)`, [low, high, a])
}

async function post(authorId: string) {
  const rows = await db.query(
    `insert into public.posts (author_id, category, body, post_type) values ($1, 'technical_discussion', 'Placeholder text', 'standard') returning id, created_at`,
    [authorId],
  )
  return { id: rows[0]!.id as string, createdAt: new Date(rows[0]!.created_at as string) }
}

describe('"N new posts" count', () => {
  it("counts a connection's post made after the newest one the member has", async () => {
    const viewer = await member()
    const author = await member()
    await connect(viewer, author)
    const older = await post(author)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await post(author)
    expect(await repository().countNewPosts(viewer, older.createdAt)).toBe(1)
  })

  it('leaves out strangers, the member\'s own posts and posts the member has already seen', async () => {
    const viewer = await member()
    const author = await member()
    const stranger = await member()
    await connect(viewer, author)
    const since = new Date(Date.now() - 60_000)
    const seen = await post(author)
    await db.query(`insert into public.post_impressions (viewer_id, post_id) values ($1, $2)`, [viewer, seen.id])
    await post(stranger)
    await post(viewer)
    await post(author)
    expect(await repository().countNewPosts(viewer, since)).toBe(1)
  })

  it("never counts the newest post the member already has, though the page's time keeps only milliseconds", async () => {
    const viewer = await member()
    const author = await member()
    await connect(viewer, author)
    const shown = await db.query(
      `insert into public.posts (author_id, category, body, post_type, created_at) values ($1, 'technical_discussion', 'Placeholder text', 'standard', '2026-11-30 06:00:00.123456+00') returning id`,
      [author],
    )
    expect(shown).toHaveLength(1)
    const since = new Date('2026-11-30T06:00:00.123Z')
    expect(await repository().countNewPosts(viewer, since)).toBe(0)
    await db.query(
      `insert into public.posts (author_id, category, body, post_type, created_at) values ($1, 'technical_discussion', 'Placeholder text', 'standard', '2026-11-30 06:00:00.124001+00')`,
      [author],
    )
    expect(await repository().countNewPosts(viewer, since)).toBe(1)
  })
})
