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
  return messageSecondsAgo(conversationId, senderId, at, minutesAgo * 60)
}

/** A message sent `secondsAgo` seconds before `at`; keeps the conversation's last message time, as sending does. */
async function messageSecondsAgo(conversationId: string, senderId: string, at: Date, secondsAgo: number) {
  const [row] = await db.query(
    `insert into public.messages (conversation_id, sender_profile_id, client_message_id, body, created_at)
     values ($1, $2, gen_random_uuid(), 'placeholder', $3::timestamptz - make_interval(secs => $4::int)) returning id, created_at`,
    [conversationId, senderId, at.toISOString(), secondsAgo],
  )
  await db.query(
    `update public.conversations set last_message_id = $2, last_message_at = $3
     where id = $1 and (last_message_at is null or last_message_at < $3::timestamptz)`,
    [conversationId, row!.id, row!.created_at],
  )
  return String(row!.id)
}

/** A notification created `secondsAgo` seconds before `at`. */
async function notificationSecondsAgo(recipientId: string, actorId: string, at: Date, secondsAgo: number) {
  const [row] = await db.query(
    `insert into public.notifications (recipient_id, actor_id, notification_type, created_at)
     values ($1, $2, 'connection_request', $3::timestamptz - make_interval(secs => $4::int)) returning id`,
    [recipientId, actorId, at.toISOString(), secondsAgo],
  )
  return String(row!.id)
}

async function queuedMessageIds(profileId: string) {
  const rows = await db.query(
    `select payload ->> 'messageId' as message_id from public.member_push_notifications
     where recipient_id = $1 and kind = 'messages' order by created_at asc, id asc`,
    [profileId],
  )
  return rows.map((row) => String(row.message_id))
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

describe('chat-app speed (owner, 26 Dec 2026)', () => {
  const seconds = (from: Date, value: number) => new Date(from.getTime() + value * 1000)

  it('a message pushes 5 seconds after it is sent, not before', async () => {
    const at = new Date()
    const member = await profile('Placeholder Member D')
    const actor = await profile('Placeholder Actor D')
    await phone(member, 'ExponentPushToken[dddddddddddddddddddddd]', at, 30)
    const chat = await conversation(member, actor)
    const sent = await messageSecondsAgo(chat, actor, at, 3)
    await repository.enqueueMessages(at)
    expect(await queuedMessageIds(member)).toEqual([])
    await repository.enqueueMessages(seconds(at, 3))
    expect(await queuedMessageIds(member)).toEqual([sent])
  })

  it('every message pushes, at most one every 10 seconds per chat, always the newest and never losing the last one', async () => {
    const at = new Date()
    const member = await profile('Placeholder Member E')
    const actor = await profile('Placeholder Actor E')
    await phone(member, 'ExponentPushToken[eeeeeeeeeeeeeeeeeeeeee]', at, 30)
    const chat = await conversation(member, actor)

    const first = await messageSecondsAgo(chat, actor, at, 6)
    await repository.enqueueMessages(at)
    expect(await queuedMessageIds(member)).toEqual([first])

    // A quick burst: two more messages; the 10 seconds since the first push hold them back...
    await messageSecondsAgo(chat, actor, seconds(at, 3), 0)
    const last = await messageSecondsAgo(chat, actor, seconds(at, 4), 0)
    await repository.enqueueMessages(seconds(at, 9))
    expect(await queuedMessageIds(member)).toEqual([first])

    // ...then only the newest of the burst pushes, and the one in between never does.
    await repository.enqueueMessages(seconds(at, 14))
    expect(await queuedMessageIds(member)).toEqual([first, last])
    await repository.enqueueMessages(seconds(at, 30))
    expect(await queuedMessageIds(member)).toEqual([first, last])

    // A later message in the same chat pushes too (no 5-minute window any more).
    const later = await messageSecondsAgo(chat, actor, seconds(at, 60), 0)
    await repository.enqueueMessages(seconds(at, 66))
    expect(await queuedMessageIds(member)).toEqual([first, last, later])
  })

  it('a member\'s own messages and muted chats never push', async () => {
    const at = new Date()
    const member = await profile('Placeholder Member F')
    const actor = await profile('Placeholder Actor F')
    await phone(member, 'ExponentPushToken[ffffffffffffffffffffff]', at, 30)
    const chat = await conversation(member, actor)
    await messageSecondsAgo(chat, member, at, 8)
    await repository.enqueueMessages(at)
    expect(await queuedMessageIds(member)).toEqual([])
    await db.query(`update public.conversation_participants set muted_at = now() where conversation_id = $1 and profile_id = $2`, [chat, member])
    await messageSecondsAgo(chat, actor, at, 7)
    await repository.enqueueMessages(at)
    expect(await queuedMessageIds(member)).toEqual([])
  })

  it('other activity pushes 10 seconds after it happens, not before', async () => {
    const at = new Date()
    const member = await profile('Placeholder Member G')
    const actor = await profile('Placeholder Actor G')
    await phone(member, 'ExponentPushToken[gggggggggggggggggggggg]', at, 30)
    const request = await notificationSecondsAgo(member, actor, at, 8)
    await repository.enqueueActivity(at)
    expect(await queuedFor(member)).toEqual([])
    await repository.enqueueActivity(seconds(at, 3))
    expect(await queuedFor(member)).toEqual([{ kind: 'connection_requests', notificationId: request }])
  })

  it('a claimed push carries when its message was sent, for the delay in the log', async () => {
    const at = new Date()
    const member = await profile('Placeholder Member H')
    const actor = await profile('Placeholder Actor H')
    await phone(member, 'ExponentPushToken[hhhhhhhhhhhhhhhhhhhhhh]', at, 30)
    const chat = await conversation(member, actor)
    const sent = await messageSecondsAgo(chat, actor, at, 6)
    await repository.enqueueMessages(at)
    const [row] = await db.query(`select created_at from public.messages where id = $1`, [sent])
    const claimed = (await repository.claimBatch(50)).filter((push) => push.recipientId === member)
    expect(claimed).toHaveLength(1)
    expect(claimed[0]!.sourceCreatedAt?.getTime()).toBe(new Date(row!.created_at as string).getTime())
  })
})
