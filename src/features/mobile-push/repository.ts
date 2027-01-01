import type { QueryResultRow } from 'pg'
import { query as databaseQuery, withTransaction as databaseTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { isPushKind, PUSH_COLUMNS, PUSH_DEFAULTS, PUSH_KINDS, type PushKind } from './kinds'

/**
 * App push notifications (migration 0124): phones, switches and the send queue. Same pattern as the activity emails
 * (features/notification-emails/sending.ts): rows are queued from what already happened (notification rows and
 * incoming messages), claimed with a 15-minute lease, and every send re-checks at the last moment.
 */
type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>
type Transaction = <T>(work: (query: Query) => Promise<T>) => Promise<T>

export const MAX_DEVICES_PER_MEMBER = 10
/** Activity pushes follow the notification row after this delay (a quick unlike or delete never pushes). */
export const ACTIVITY_PUSH_DELAY_SECONDS = 10
export const ACTIVITY_PUSH_LOOKBACK_MINUTES = 60
/**
 * Chat-app speed (owner, 26 Dec 2026): a message pushes 5 seconds after it is sent unless read meanwhile; every
 * message can push, at most one push per recipient and conversation every 10 seconds, always for the newest message.
 */
export const MESSAGE_PUSH_DELAY_SECONDS = 5
export const MESSAGE_PUSH_THROTTLE_SECONDS = 10
export const MESSAGE_PUSH_LOOKBACK_MINUTES = 15
const MAX_ATTEMPTS = 5
const STALE_AFTER_MINUTES = 60
const RETENTION_DAYS = 30

const ACTIVITY_TYPES_SQL = `('connection_request', 'post_comment', 'comment_reply', 'post_mention', 'comment_mention', 'photo_tag')`
const ACTIVE_ACCOUNT_SQL = `('active', 'restricted')`
const TOKEN_PATTERN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/

export function isExpoPushToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_PATTERN.test(value)
}

const KIND_ENABLED_SQL = (preferenceRef: string, kindExpression: string) => `case ${kindExpression}
  when 'messages' then coalesce(${preferenceRef}.push_messages, true)
  when 'connection_requests' then coalesce(${preferenceRef}.push_connection_requests, true)
  when 'comments' then coalesce(${preferenceRef}.push_comments, true)
  when 'mentions' then coalesce(${preferenceRef}.push_mentions, true)
  else false end`

/**
 * Only what happened after the recipient's phone registered (owner, 25 Dec 2026): a member gets no push for a
 * notification or message created before they registered a phone, so switching pushes on (or registering a phone)
 * never sends a backlog. registerDevice restarts created_at when a token moves to another member.
 */
const REGISTERED_BEFORE_SQL = (recipientRef: string, createdAtRef: string) => `exists (
             select 1 from public.mobile_push_devices device
             where device.profile_id = ${recipientRef}
               and device.created_at <= ${createdAtRef}
           )`

/** A phone that may receive pushes: its sign-in is still current (not signed out). */
const LIVE_DEVICE_SQL = `
  from public.mobile_push_devices device
  left join public.auth_sessions session on session.id = device.auth_session_id
  where device.profile_id = $1
    and (device.auth_session_id is null or session.revoked_at is null)`

export type PushDelivery = {
  id: string
  recipientId: string
  kind: PushKind
  notificationId: string | null
  payload: { conversationId?: string; messageId?: string } | null
  recipientActive: boolean
  kindEnabled: boolean
  sentLastHour: number
  stale: boolean
  /** When the message was sent or the notification created: the log shows seconds from then to the push. */
  sourceCreatedAt: Date | null
}

export type MessagePushDetails = {
  senderName: string | null
  senderActive: boolean
  blocked: boolean
  muted: boolean
  unread: boolean
}

function runtimeTransaction<T>(work: (query: Query) => Promise<T>) {
  return databaseTransaction((client: DatabaseQueryClient) => work(async (text, values) => (await client.query(text, values ? [...values] : undefined)).rows))
}

export function createMobilePushRepository(input: { query?: Query; transaction?: Transaction } = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))
  const transaction = input.transaction ?? runtimeTransaction

  return {
    /** Registers (or moves) a phone's token to this member and sign-in, and trims to the 10 newest phones. */
    async registerDevice(device: { profileId: string; sessionId: string | null; token: string; platform: 'ios' | 'android'; appVersion: string | null }) {
      if (!isExpoPushToken(device.token)) throw new Error('push_token_invalid')
      return transaction(async (query) => {
        await query(
          `insert into public.mobile_push_devices as existing (profile_id, auth_session_id, token, platform, app_version)
           values ($1, $2, $3, $4, $5)
           on conflict (token) do update
             set created_at = case
                   when existing.profile_id = excluded.profile_id then existing.created_at
                   else now()
                 end,
                 profile_id = excluded.profile_id,
                 auth_session_id = excluded.auth_session_id,
                 platform = excluded.platform,
                 app_version = excluded.app_version,
                 last_seen_at = now()`,
          [device.profileId, device.sessionId, device.token, device.platform, device.appVersion],
        )
        await query(
          `delete from public.mobile_push_devices
           where profile_id = $1
             and id not in (
               select id from public.mobile_push_devices where profile_id = $1 order by last_seen_at desc, id desc limit $2
             )`,
          [device.profileId, MAX_DEVICES_PER_MEMBER],
        )
      })
    },

    /** Removes the member's own phone (signing out, or notifications turned off on the phone). */
    async removeDevice(profileId: string, token: string) {
      await queryRows(`delete from public.mobile_push_devices where profile_id = $1 and token = $2`, [profileId, token])
    },

    /** Tokens Expo says no longer reach an app (uninstalled). */
    async removeTokens(tokens: string[]) {
      if (!tokens.length) return 0
      const rows = await queryRows(`delete from public.mobile_push_devices where token = any($1::text[]) returning 1 as removed`, [tokens])
      return rows.length
    },

    async liveDevices(profileId: string): Promise<{ token: string; platform: string }[]> {
      const rows = await queryRows(`select device.token, device.platform ${LIVE_DEVICE_SQL} order by device.last_seen_at desc`, [profileId])
      return rows.map((row) => ({ token: String(row.token), platform: String(row.platform) }))
    },

    async getPreferences(profileId: string): Promise<Record<PushKind, boolean>> {
      const columns = PUSH_KINDS.map((kind) => PUSH_COLUMNS[kind]).join(', ')
      const rows = await queryRows(`select ${columns} from public.member_preferences where profile_id = $1`, [profileId])
      const result = { ...PUSH_DEFAULTS }
      for (const kind of PUSH_KINDS) {
        const value = rows[0]?.[PUSH_COLUMNS[kind]]
        if (typeof value === 'boolean') result[kind] = value
      }
      return result
    },

    async setPreference(profileId: string, kind: PushKind, enabled: boolean) {
      if (!isPushKind(kind) || typeof enabled !== 'boolean') throw new Error('push_preference_invalid')
      const column = PUSH_COLUMNS[kind]
      const rows = await queryRows(
        `insert into public.member_preferences (profile_id, ${column}, updated_at)
         select profile.id, $2, now() from public.profiles profile where profile.id = $1
         on conflict (profile_id) do update set ${column} = excluded.${column}, updated_at = now()
         returning profile_id`,
        [profileId, enabled],
      )
      return rows.length > 0
    },

    /**
     * One push per new, unread activity notification whose kind the recipient keeps on, for members whose phone was
     * registered before the notification was created. Read from members with a registered phone (their first
     * registration time is the same test as REGISTERED_BEFORE_SQL), so each sweep is an index lookup per member with a
     * phone, not a scan of every notification.
     */
    async enqueueActivity(now: Date, limit = 200) {
      const rows = await queryRows(
        `insert into public.member_push_notifications (dedupe_key, recipient_id, kind, notification_id)
         select 'notification:' || n.id::text,
                n.recipient_id,
                case
                  when n.notification_type = 'connection_request' then 'connection_requests'
                  when n.notification_type in ('post_comment', 'comment_reply') then 'comments'
                  else 'mentions'
                end,
                n.id
         from (
           select device.profile_id, min(device.created_at) as first_registered_at
           from public.mobile_push_devices device
           group by device.profile_id
         ) phone
         join public.notifications n
           on n.recipient_id = phone.profile_id
          and n.read_at is null
          and n.created_at > $1::timestamptz - make_interval(mins => $2::int)
          and n.created_at <= $1::timestamptz - make_interval(secs => $3::int)
          and n.created_at >= phone.first_registered_at
         left join public.member_preferences preference on preference.profile_id = n.recipient_id
         where n.notification_type in ${ACTIVITY_TYPES_SQL}
           and n.actor_id is not null
           and n.actor_id <> n.recipient_id
           and case
                 when n.notification_type = 'connection_request' then coalesce(preference.push_connection_requests, true)
                 when n.notification_type in ('post_comment', 'comment_reply') then coalesce(preference.push_comments, true)
                 else coalesce(preference.push_mentions, true)
               end
         order by n.created_at asc
         limit $4
         on conflict (dedupe_key) do nothing
         returning id`,
        [now.toISOString(), ACTIVITY_PUSH_LOOKBACK_MINUTES, ACTIVITY_PUSH_DELAY_SECONDS, Math.max(1, Math.min(500, Math.floor(limit)))],
      )
      return rows.length
    },

    /**
     * Chat-app speed (owner, 26 Dec 2026): the newest incoming message of each conversation, 5 seconds after it was
     * sent, becomes one push for each other participant (not muted, the messages switch on, a phone registered before
     * the message was sent), unless that participant had a message push for the conversation in the last 10 seconds.
     * One push per message (dedupe key), so a message is never pushed twice; a message held back by the 10 seconds is
     * still the newest at a later sweep and is pushed then, unless a newer message replaced it. So the last message of
     * a burst always pushes, and an older one never pushes after a newer one. Whether it is still unread is checked
     * when it is sent. Read from conversations with a recent message (index on last_message_at) and each
     * conversation's newest messages (index on conversation_id, created_at), not a scan of every message.
     */
    async enqueueMessages(now: Date, limit = 200) {
      const rows = await queryRows(
        `insert into public.member_push_notifications (dedupe_key, recipient_id, kind, payload)
         select 'message:' || participant.profile_id::text || ':' || latest.id::text,
                participant.profile_id,
                'messages',
                jsonb_build_object('conversationId', conversation.id::text, 'messageId', latest.id::text)
         from public.conversations conversation
         join public.conversation_participants participant on participant.conversation_id = conversation.id
         join lateral (
           select message.id, message.created_at
           from public.messages message
           where message.conversation_id = conversation.id
             and message.deleted_at is null
             and message.sender_profile_id <> participant.profile_id
             and message.created_at > $1::timestamptz - make_interval(mins => $2::int)
             and message.created_at <= $1::timestamptz - make_interval(secs => $3::int)
           order by message.created_at desc, message.id desc
           limit 1
         ) latest on true
         left join public.member_preferences preference on preference.profile_id = participant.profile_id
         where conversation.last_message_at > $1::timestamptz - make_interval(mins => $2::int)
           and participant.muted_at is null
           and coalesce(preference.push_messages, true)
           and ${REGISTERED_BEFORE_SQL('participant.profile_id', 'latest.created_at')}
           and not exists (
             select 1 from public.member_push_notifications recent
             where recent.recipient_id = participant.profile_id
               and recent.kind = 'messages'
               and recent.created_at > $1::timestamptz - make_interval(secs => $4::int)
               and recent.payload ->> 'conversationId' = conversation.id::text
           )
         order by latest.created_at asc
         limit $5
         on conflict (dedupe_key) do nothing
         returning id`,
        [now.toISOString(), MESSAGE_PUSH_LOOKBACK_MINUTES, MESSAGE_PUSH_DELAY_SECONDS, MESSAGE_PUSH_THROTTLE_SECONDS, Math.max(1, Math.min(500, Math.floor(limit)))],
      )
      return rows.length
    },

    /** Claims due pushes with a 15-minute lease, so a crashed send is retried and never doubled. */
    async claimBatch(limit = 25): Promise<PushDelivery[]> {
      const bounded = Math.max(1, Math.min(50, Math.floor(limit)))
      return transaction(async (query) => {
        const rows = await query(
          `with picked as (
             select push.id
             from public.member_push_notifications push
             where push.status = 'pending'
               and push.next_attempt_at <= now()
               and push.attempts < $2
             order by push.next_attempt_at asc, push.id asc
             for update skip locked
             limit $1
           )
           update public.member_push_notifications push
           set attempts = push.attempts + 1,
               next_attempt_at = now() + interval '15 minutes'
           from picked
           where push.id = picked.id
           returning
             push.id, push.recipient_id, push.kind, push.notification_id, push.payload,
             coalesce((select recipient.account_status in ${ACTIVE_ACCOUNT_SQL}
                       from public.profiles recipient where recipient.id = push.recipient_id), false) as recipient_active,
             coalesce((select ${KIND_ENABLED_SQL('preference', 'push.kind')}
                       from public.member_preferences preference
                       where preference.profile_id = push.recipient_id), true) as kind_enabled,
             (select count(*)::int
              from public.member_push_notifications recent
              where recent.recipient_id = push.recipient_id
                and recent.kind = push.kind
                and recent.status = 'sent'
                and recent.created_at > now() - interval '2 hours'
                and recent.sent_at > now() - interval '1 hour') as sent_last_hour,
             push.created_at < now() - make_interval(mins => $3::int) as stale,
             case
               when push.notification_id is not null then
                 (select n.created_at from public.notifications n where n.id = push.notification_id)
               when push.kind = 'messages' and push.payload ->> 'messageId' ~ '^[0-9a-fA-F-]{36}$' then
                 (select m.created_at from public.messages m where m.id = (push.payload ->> 'messageId')::uuid)
             end as source_created_at`,
          [bounded, MAX_ATTEMPTS, STALE_AFTER_MINUTES],
        )
        return rows.flatMap((row): PushDelivery[] => (isPushKind(row.kind)
          ? [{
              id: String(row.id),
              recipientId: String(row.recipient_id),
              kind: row.kind,
              notificationId: row.notification_id ? String(row.notification_id) : null,
              payload: (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) ?? null,
              recipientActive: row.recipient_active === true,
              kindEnabled: row.kind_enabled !== false,
              sentLastHour: Number(row.sent_last_hour ?? 0),
              stale: row.stale === true,
              sourceCreatedAt: row.source_created_at ? new Date(row.source_created_at as string | Date) : null,
            }]
          : []))
      })
    },

    /** A message push at send time: is the message still unread, the sender active and not blocked either way? */
    async messageDetails(recipientId: string, conversationId: string, messageId: string): Promise<MessagePushDetails | null> {
      const rows = await queryRows(
        `select sender.full_name as sender_name,
                coalesce(sender.account_status in ${ACTIVE_ACCOUNT_SQL}, false) as sender_active,
                mine.muted_at is not null as muted,
                exists (
                  select 1 from public.user_blocks block
                  where (block.blocker_id = $1 and block.blocked_id = message.sender_profile_id)
                     or (block.blocker_id = message.sender_profile_id and block.blocked_id = $1)
                ) as blocked,
                (
                  message.deleted_at is null
                  and (mine.cleared_before is null or message.created_at > mine.cleared_before)
                  and (
                    read_cursor.id is null
                    or message.created_at > read_cursor.created_at
                    or (message.created_at = read_cursor.created_at and message.id > read_cursor.id)
                  )
                ) as unread
         from public.conversation_participants mine
         join public.messages message on message.conversation_id = mine.conversation_id and message.id = $3
         join public.profiles sender on sender.id = message.sender_profile_id
         left join public.messages read_cursor
           on read_cursor.id = mine.last_read_message_id
          and read_cursor.conversation_id = mine.conversation_id
         where mine.profile_id = $1 and mine.conversation_id = $2`,
        [recipientId, conversationId, messageId],
      )
      const row = rows[0]
      if (!row) return null
      return {
        senderName: (row.sender_name as string | null) ?? null,
        senderActive: row.sender_active === true,
        blocked: row.blocked === true,
        muted: row.muted === true,
        unread: row.unread === true,
      }
    },

    async markSent(id: string, tickets: { id: string; token: string }[]) {
      await queryRows(
        `update public.member_push_notifications
         set status = 'sent', sent_at = now(), last_error = null, tickets = $2::jsonb
         where id = $1`,
        [id, JSON.stringify(tickets)],
      )
    },

    async markSkipped(id: string, reason: string) {
      await queryRows(`update public.member_push_notifications set status = 'skipped', last_error = left($2, 500) where id = $1`, [id, reason])
    },

    async markFailed(id: string, error: string, retryable: boolean) {
      await queryRows(
        `update public.member_push_notifications
         set status = case when $3 and attempts < $4 then 'pending' else 'failed' end,
             last_error = left($2, 500),
             next_attempt_at = case when $3 and attempts < $4 then now() + make_interval(mins => greatest(2, attempts * 5)) else next_attempt_at end
         where id = $1`,
        [id, error, retryable, MAX_ATTEMPTS],
      )
    },

    /** Sent pushes whose receipts are due (Expo keeps them for a day; read after 15 minutes). */
    async dueReceipts(limit = 200): Promise<{ id: string; tickets: { id: string; token: string }[] }[]> {
      const rows = await queryRows(
        `select id, tickets from public.member_push_notifications
         where status = 'sent' and receipts_checked_at is null
           and sent_at < now() - interval '15 minutes'
           and sent_at > now() - interval '20 hours'
         order by sent_at asc
         limit $1`,
        [Math.max(1, Math.min(500, Math.floor(limit)))],
      )
      return rows.map((row) => ({
        id: String(row.id),
        tickets: ((typeof row.tickets === 'string' ? JSON.parse(row.tickets) : row.tickets) ?? []) as { id: string; token: string }[],
      }))
    },

    async markReceiptsChecked(ids: string[]) {
      if (!ids.length) return
      await queryRows(`update public.member_push_notifications set receipts_checked_at = now() where id = any($1::uuid[])`, [ids])
    },

    /** Finished queue rows older than 30 days, a bounded batch at a time. */
    async purgeOld(limit = 500) {
      const rows = await queryRows(
        `delete from public.member_push_notifications
         where id in (
           select id from public.member_push_notifications
           where status <> 'pending' and created_at < now() - make_interval(days => $1::int)
           limit $2
         )
         returning 1 as purged`,
        [RETENTION_DAYS, limit],
      )
      return rows.length
    },
  }
}

export type MobilePushRepository = ReturnType<typeof createMobilePushRepository>
