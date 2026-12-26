import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createMobilePushRepository } from './repository'

/**
 * App pushes against the real schema (PGlite, every migration; owner, 25 Dec 2026): nobody gets a push until their
 * phone registers, and nothing that happened before the registration is pushed, so switching pushes on sends no
 * backlog. Placeholder data and fake push tokens only.
 */
let db: TestDatabase
let repository: ReturnType<typeof createMobilePushRepository>

async function profile(name: string) {
  const [row] = await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), $1) returning id`, [name])
  return String(row!.id)
}

/** A notification created `minutesAgo` minutes before `at`. */
async function notification(recipientId: string, actorId: string, at: Date, minutesAgo: number) {
  const [row] = await db.query(
    `insert into public.notifications (recipient_id, actor_id, notification_type, created_at)
     values ($1, $2, 'connection_request', $3::timestamptz - make_interval(mins => $4::int)) returning id`,
    [recipientId, actorId, at.toISOString(), minutesAgo],
  )
  return String(row!.id)
}

async function conversation(a: string, b: string) {
  const [low, high] = a < b ? [a, b] : [b, a]
  const [row] = await db.query(`insert into public.conversations (direct_user_low_id, direct_user_high_id) values ($1, $2) returning id`, [low, high])
  const id = String(row!.id)
  await db.query(`insert into public.conversation_participants (conversation_id, profile_id) values ($1, $2), ($1, $3)`, [id, a, b])
  return id
}

async function message(conversationId: string, senderId: string, at: Date, minutesAgo: number) {
  await db.query(
    `insert into public.messages (conversation_id, sender_profile_id, client_message_id, body, created_at)
     values ($1, $2, gen_random_uuid(), 'placeholder', $3::timestamptz - make_interval(mins => $4::int))`,
    [conversationId, senderId, at.toISOString(), minutesAgo],
  )
}

/** Registers a phone and backdates its registration to `minutesAgo` minutes before `at`. */
async function phone(profileId: string, token: string, at: Date, minutesAgo: number) {
  await repository.registerDevice({ profileId, sessionId: null, token, platform: 'android', appVersion: '1.0.0' })
  await db.query(
    `update public.mobile_push_devices set created_at = $2::timestamptz - make_interval(mins => $3::int) where token = $1`,
    [token, at.toISOString(), minutesAgo],
  )
}

async function queuedFor(profileId: string) {
  const rows = await db.query(`select kind, notification_id from public.member_push_notifications where recipient_id = $1`, [profileId])
  return rows.map((row) => ({ kind: String(row.kind), notificationId: row.notification_id ? String(row.notification_id) : null }))
}

beforeAll(async () => {
  db = await createTestDatabase()
  repository = createMobilePushRepository({ query: db.query, transaction: db.transaction })
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('no push before the phone registers', () => {
  it('queues nothing for a member without a registered phone', async () => {
    const at = new Date()
    const member = await profile('Placeholder Member A')
    const actor = await profile('Placeholder Actor A')
    await notification(member, actor, at, 5)
    await message(await conversation(member, actor), actor, at, 2)
    await repository.enqueueActivity(at)
    await repository.enqueueMessages(at)
    expect(await queuedFor(member)).toEqual([])
  })

  it('pushes only what happened after the registration, never the backlog from before it', async () => {
    const at = new Date()
    const member = await profile('Placeholder Member B')
    const actor = await profile('Placeholder Actor B')
    const before = await notification(member, actor, at, 40)
    const after = await notification(member, actor, at, 3)
    const chat = await conversation(member, actor)
    await message(chat, actor, at, 10)
    await phone(member, 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]', at, 8)

    await repository.enqueueActivity(at)
    await repository.enqueueMessages(at)
    expect(await queuedFor(member)).toEqual([{ kind: 'connection_requests', notificationId: after }])
    expect((await queuedFor(member)).some((row) => row.notificationId === before)).toBe(false)

    // A message after the registration is pushed.
    await message(chat, actor, at, 2)
    await repository.enqueueMessages(at)
    expect((await queuedFor(member)).map((row) => row.kind).sort()).toEqual(['connection_requests', 'messages'])
  })

  it('a phone passed to another member pushes nothing from before it moved', async () => {
    const at = new Date()
    const first = await profile('Placeholder First Owner')
    const second = await profile('Placeholder Second Owner')
    const actor = await profile('Placeholder Actor C')
    const token = 'ExponentPushToken[cccccccccccccccccccccc]'
    await phone(first, token, at, 50)
    await notification(second, actor, at, 10)

    // The same phone registers again for its first owner: its registration time stays.
    await repository.registerDevice({ profileId: first, sessionId: null, token, platform: 'android', appVersion: '1.0.1' })
    const [kept] = await db.query(`select created_at < now() - interval '40 minutes' as old from public.mobile_push_devices where token = $1`, [token])
    expect(kept!.old).toBe(true)

    // It moves to the second member now: their notification from 10 minutes ago is not pushed.
    await repository.registerDevice({ profileId: second, sessionId: null, token, platform: 'android', appVersion: '1.0.1' })
    await repository.enqueueActivity(at)
    expect(await queuedFor(second)).toEqual([])
  })
})
