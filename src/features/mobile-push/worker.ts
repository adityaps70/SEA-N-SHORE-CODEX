import { createNotificationEmailRepository, type ActivityDetails } from '@/features/notification-emails/sending'
import {
  createExpoPushClient,
  EXPO_RECEIPTS_BATCH,
  EXPO_SEND_BATCH,
  ExpoPushError,
  loadExpoPushAccessToken,
  mobilePushEnabled,
  type ExpoPushClient,
  type ExpoPushMessage,
} from './expo-client'
import { pushBody, pushChannel, type PushTarget } from './kinds'
import { createMobilePushRepository, type MobilePushRepository, type PushDelivery } from './repository'

/** At most this many pushes of one kind per member an hour (as the activity emails); the rest stay in the app. */
export const PUSHES_PER_HOUR = 10
/** Chat-app speed (owner, 26 Dec 2026): every message can push, so up to 100 message pushes an hour. */
export const MESSAGE_PUSHES_PER_HOUR = 100

type Outcome = 'sent' | 'skipped' | 'failed' | 'retry'
type SendResult = { outcome: Outcome; error?: string; reason?: string }
type Rendered = { body: string; target: PushTarget; notificationId: string | null; replaceKey?: string }

/** The code of a skip reason, e.g. "expo_rejected" from "expo_rejected DeviceNotRegistered: ...": letters and _ only. */
export function skipReasonCode(reason: string | undefined) {
  const code = (reason ?? '').split(' ')[0] ?? ''
  return /^[a-z_]{1,40}$/.test(code) ? code : 'other'
}

const ACTIVITY_TYPES = new Set(['connection_request', 'post_comment', 'comment_reply', 'post_mention', 'comment_mention', 'photo_tag'])

/**
 * Sends the queued app pushes (owner, 17 Dec 2026): Expo push service, the other member's name only (never message or
 * comment text), all four kinds on unless the member turns one off. Runs in the outbox worker beside the activity
 * emails, with the same last-moment checks (it reuses their activityDetails). Off unless MOBILE_PUSH_ENABLED=1 and an
 * Expo access token is configured. Logs carry counts only, plus Expo's reason (error code and message) when it refuses
 * a send, so a refused token can be read from the worker's log; never a token, a name or any text.
 */
export function createMobilePushWorker(input: {
  repository?: MobilePushRepository
  activityDetails?: (recipientId: string, notificationId: string) => Promise<ActivityDetails | null>
  client?: ExpoPushClient | null
  loadAccessToken?: () => Promise<string | null>
  enabled?: () => boolean
  now?: () => Date
} = {}) {
  const repository = input.repository ?? createMobilePushRepository()
  const activityDetails = input.activityDetails ?? ((recipientId: string, notificationId: string) => createNotificationEmailRepository().activityDetails(recipientId, notificationId))
  const enabled = input.enabled ?? (() => mobilePushEnabled())
  const now = input.now ?? (() => new Date())
  let client: ExpoPushClient | null | undefined = input.client

  async function resolveClient() {
    if (client !== undefined) return client
    const token = await (input.loadAccessToken ?? loadExpoPushAccessToken)()
    client = token ? createExpoPushClient({ accessToken: token }) : null
    return client
  }

  async function render(delivery: PushDelivery): Promise<Rendered | string> {
    if (delivery.kind === 'messages') {
      const conversationId = delivery.payload?.conversationId
      const messageId = delivery.payload?.messageId
      if (!conversationId || !messageId) return 'invalid_payload'
      const details = await repository.messageDetails(delivery.recipientId, conversationId, messageId)
      if (!details) return 'message_gone'
      if (!details.unread) return 'already_read'
      if (details.muted) return 'muted'
      if (!details.senderActive) return 'actor_unavailable'
      if (details.blocked) return 'blocked'
      // The newest message's push replaces the older one from the same chat on the phone.
      return { body: pushBody('message', details.senderName)!, target: { kind: 'conversation', conversationId }, notificationId: null, replaceKey: `conversation:${conversationId}` }
    }
    if (!delivery.notificationId) return 'notification_gone'
    const details = await activityDetails(delivery.recipientId, delivery.notificationId)
    if (!details) return 'notification_gone'
    if (!ACTIVITY_TYPES.has(details.type)) return 'unsupported_type'
    if (!details.actorId || details.actorId === delivery.recipientId) return 'self_action'
    if (details.read) return 'already_read'
    if (!details.actorActive) return 'actor_unavailable'
    if (details.blocked) return 'blocked'
    if (!details.contentAvailable) return 'content_unavailable'
    const body = pushBody(details.type, details.actorName)
    if (!body) return 'unsupported_type'
    const target: PushTarget = details.type === 'connection_request' || !details.postId
      ? { kind: 'network' }
      : { kind: 'post', postId: details.postId, commentId: details.commentId }
    return { body, target, notificationId: delivery.notificationId }
  }

  async function sendOne(delivery: PushDelivery, expo: ExpoPushClient): Promise<SendResult> {
    const skip = async (reason: string, error?: string) => {
      await repository.markSkipped(delivery.id, reason)
      return { outcome: 'skipped' as const, reason, ...(error ? { error } : {}) }
    }
    if (!delivery.recipientActive) return skip('recipient_inactive')
    if (!delivery.kindEnabled) return skip('push_kind_off')
    if (delivery.stale) return skip('stale')
    if (delivery.sentLastHour >= (delivery.kind === 'messages' ? MESSAGE_PUSHES_PER_HOUR : PUSHES_PER_HOUR)) return skip('hourly_cap')
    const devices = await repository.liveDevices(delivery.recipientId)
    if (!devices.length) return skip('no_device')
    const rendered = await render(delivery)
    if (typeof rendered === 'string') return skip(rendered)
    const messages: ExpoPushMessage[] = devices.slice(0, EXPO_SEND_BATCH).map((device) => ({
      to: device.token,
      body: rendered.body,
      data: { target: rendered.target, ...(rendered.notificationId ? { notificationId: rendered.notificationId } : {}) },
      sound: 'default',
      priority: 'high',
      channelId: pushChannel(delivery.kind),
      ...(rendered.replaceKey ? { collapseId: rendered.replaceKey, tag: rendered.replaceKey } : {}),
    }))
    try {
      const tickets = await expo.send(messages)
      const gone: string[] = []
      const accepted: { id: string; token: string }[] = []
      let rejected: string | null = null
      tickets.forEach((ticket, index) => {
        const token = messages[index]!.to
        if (ticket.status === 'ok') accepted.push({ id: ticket.id, token })
        else if (ticket.details?.error === 'DeviceNotRegistered') gone.push(token)
        else rejected ??= ticketError(ticket)
      })
      await repository.removeTokens(gone)
      if (!accepted.length) {
        if (gone.length && !rejected) return skip('device_not_registered')
        const reason = rejected ? `expo_rejected ${rejected}` : 'expo_rejected'
        return skip(reason, reason)
      }
      await repository.markSent(delivery.id, accepted)
      return { outcome: 'sent' }
    } catch (error) {
      const retryable = error instanceof ExpoPushError && error.retryable
      const message = error instanceof ExpoPushError ? error.message : 'unknown_error'
      await repository.markFailed(delivery.id, message, retryable)
      return { outcome: retryable ? 'retry' : 'failed', error: message }
    }
  }

  return {
    /** Every 5 seconds: queue new pushes, then send a batch of due ones. Counts only. */
    async runSweep(limit = 25) {
      const empty = { queued: 0, claimed: 0, sent: 0, failed: 0, skipped: 0, retrying: 0 }
      if (!enabled()) return { ...empty, disabled: 'switch' as const }
      const expo = await resolveClient()
      if (!expo) return { ...empty, disabled: 'token' as const }
      const at = now()
      const queued = await repository.enqueueActivity(at) + await repository.enqueueMessages(at)
      const deliveries = await repository.claimBatch(limit)
      const counts = { sent: 0, failed: 0, skipped: 0, retrying: 0 }
      let error: string | null = null
      const sentNow = new Map<string, number>()
      // Owner, 26 Dec 2026: why each push was skipped (a reason code only, e.g. already_read, no_device, muted) and the
      // seconds from the message or notification to the send, so delays show in the log. Never names, text or tokens.
      const skippedReasons: Record<string, number> = {}
      const sendDelaySeconds: number[] = []
      for (const delivery of deliveries) {
        const key = `${delivery.recipientId}:${delivery.kind}`
        const { outcome: result, error: refusal, reason } = await sendOne({ ...delivery, sentLastHour: delivery.sentLastHour + (sentNow.get(key) ?? 0) }, expo)
        error ??= refusal ?? null
        if (result === 'sent') {
          sentNow.set(key, (sentNow.get(key) ?? 0) + 1)
          counts.sent += 1
          if (delivery.sourceCreatedAt) sendDelaySeconds.push(Math.max(0, Math.round((now().getTime() - delivery.sourceCreatedAt.getTime()) / 1000)))
        }
        if (result === 'failed') counts.failed += 1
        if (result === 'skipped') {
          counts.skipped += 1
          const code = skipReasonCode(reason)
          skippedReasons[code] = (skippedReasons[code] ?? 0) + 1
        }
        if (result === 'retry') {
          counts.retrying += 1
          // Expo is rate limiting or down: leave the rest of the batch for the next sweep.
          break
        }
      }
      // Expo's first refusal in this sweep (code and message only), e.g. "expo_http_401 UNAUTHORIZED: ...".
      return {
        queued,
        claimed: deliveries.length,
        ...counts,
        ...(counts.skipped ? { skippedReasons } : {}),
        ...(sendDelaySeconds.length ? { sendDelaySeconds } : {}),
        ...(error ? { error } : {}),
        disabled: null,
      }
    },

    /** Every 15 minutes: read Expo's receipts and remove tokens of phones that uninstalled the app. Counts only. */
    async runReceiptSweep() {
      const counts = { checked: 0, removed: 0, purged: 0 }
      const errors: Record<string, number> = {}
      if (!enabled()) return { ...counts, disabled: 'switch' as const }
      const expo = await resolveClient()
      if (!expo) return { ...counts, disabled: 'token' as const }
      const due = await repository.dueReceipts(200)
      const tickets = due.flatMap((row) => row.tickets).slice(0, EXPO_RECEIPTS_BATCH)
      if (tickets.length) {
        const receipts = await expo.receipts(tickets.map((ticket) => ticket.id))
        const gone = tickets
          .filter((ticket) => { const receipt = receipts[ticket.id]; return receipt?.status === 'error' && receipt.details?.error === 'DeviceNotRegistered' })
          .map((ticket) => ticket.token)
        counts.removed = await repository.removeTokens([...new Set(gone)])
        // Other receipt errors by Expo's code (e.g. InvalidCredentials: the app's FCM/APNs keys), counts only.
        for (const ticket of tickets) {
          const receipt = receipts[ticket.id]
          if (receipt?.status !== 'error' || receipt.details?.error === 'DeviceNotRegistered') continue
          const code = ticketError(receipt)
          errors[code] = (errors[code] ?? 0) + 1
        }
      }
      const checkedIds = new Set(tickets.map((ticket) => ticket.id))
      const done = due.filter((row) => row.tickets.every((ticket) => checkedIds.has(ticket.id))).map((row) => row.id)
      await repository.markReceiptsChecked(done)
      counts.checked = done.length
      counts.purged = await repository.purgeOld()
      return { ...counts, ...(Object.keys(errors).length ? { errors } : {}), disabled: null }
    },
  }
}

/** Expo's error code of a refused ticket or receipt (e.g. InvalidCredentials), printable and short. */
function ticketError(ticket: { details?: { error?: string } }) {
  const code = typeof ticket.details?.error === 'string' ? ticket.details.error.replace(/[^A-Za-z0-9_]/g, '').slice(0, 60) : ''
  return code || 'unknown'
}
