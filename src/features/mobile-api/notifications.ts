import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { NOTIFICATION_FILTERS, notificationMatchesFilter, type NotificationFilter } from '@/features/notifications/filters'
import type { NetworkNotification, NetworkNotificationType } from '@/features/notifications/types'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1): the member's notifications, with the website's own notification code
 * (features/notifications/queries.ts: the /notifications page): its wording, grouping of reactions and comments, post
 * previews (signed photos) and "this post is no longer available" rule.
 *
 * GET  /notifications[?filter=all|jobs|my_posts|mentions|learning] → { notifications, unreadCount, filter }
 *      the latest 50, newest first, only MOBILE_NOTIFICATION_TYPES. `filter` is the website's chip (features/notifications/
 *      filters.ts, the same rule), applied to the same latest 50 the website's page filters; `unreadCount` is always
 *      the member's whole count, as the website's header shows it.
 * POST /notifications/read { ids: string[] } | { all: true } → { unreadCount }   (a grouped row sends all its `ids`)
 * POST /notifications/delete { ids: string[] } (1–50) → { deleted, unreadCount }   (H3, the website's "Delete
 *      notification": a grouped row sends all its `ids`; only the member's own are deleted. Fewer deleted than sent
 *      answers 404 with the website's words: the others were already gone, refresh the list.)
 *
 * Each notification says where it leads as a `target` the app can open natively: a post (and comment), a member's
 * profile, an organisation, the network's requests, job alerts, or `web` (the website's page, absolute) for what the
 * app doesn't have yet; `none` when the post is gone.
 */
export type MobileNotificationTarget =
  | { kind: 'post'; postId: string; commentId: string | null }
  | { kind: 'profile'; slug: string }
  | { kind: 'organization'; slug: string }
  | { kind: 'network' }
  | { kind: 'jobs' }
  | { kind: 'web'; url: string }
  | { kind: 'none' }

export type MobileNotification = {
  id: string
  /** Every notification this row stands for (a grouped row stands for several): mark them all read together. */
  ids: string[]
  type: string
  createdAt: string
  read: boolean
  /** Mentions, tags, requests, job matches and event changes: shown as important until read. */
  important: boolean
  actor: { slug: string; fullName: string; avatarUrl: string | null } | null
  /** The website's sentence, e.g. "Anna Mate commented on your post." */
  message: string
  preview: { text: string; imageUrl: string | null } | null
  target: MobileNotificationTarget
}

/**
 * The only notifications the app shows (owner, 18 Dec 2026): a member's own news. Admin and moderation, Learn Studio
 * (a trainer's course reviews and grading), organisation management and plans/payments stay on the website, so their
 * notifications never reach the app, nor its unread count. An allow-list: a type added to the website later stays out
 * of the app until it is added here.
 */
export const MOBILE_NOTIFICATION_TYPES = [
  'connection_request',
  'connection_accepted',
  'new_follower',
  'post_comment',
  'comment_reply',
  'post_reaction',
  'comment_reaction',
  'post_mention',
  'comment_mention',
  'photo_tag',
  'organization_mention',
  'event_cancelled',
  'group_join_request',
  'group_join_approved',
  'group_post',
  'job_alert_match',
  'learning_enrolled',
  'learning_lessons_released',
  'learning_assignment_graded',
  'learning_quiz_graded',
  'learning_certificate_issued',
  'learning_certificate_expiring',
  'learning_announcement',
  'learning_session_reminder',
  // Dec 2026, iPhone videos: the member's own video could not be prepared; opens the post.
  'feed_video_failed',
] as const satisfies readonly NetworkNotificationType[]

const allowed: ReadonlySet<string> = new Set(MOBILE_NOTIFICATION_TYPES)

export function isMobileNotificationType(type: string) {
  return allowed.has(type)
}

const LIMIT = 50
const filterParam = z.enum(NOTIFICATION_FILTERS)
const MARK_MAX = 100
/** The website's limit (notifications/actions.ts parseNotificationIds): 50 ids, each a uuid. */
const DELETE_MAX = 50
const deleteBody = z.object({ ids: z.array(z.string().uuid()).min(1).max(DELETE_MAX) }).strict()
const readBody = z.union([
  z.object({ all: z.literal(true) }).strict(),
  z.object({ ids: z.array(z.string().uuid()).min(1).max(MARK_MAX) }).strict(),
])

export function notificationTarget(notification: NetworkNotification, origin: string): MobileNotificationTarget {
  if (notification.postUnavailable) return { kind: 'none' }
  const url = new URL(notification.destination, origin)
  const parts = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part))
  if (parts[0] === 'posts' && parts[1] && parts.length === 2) {
    const comment = url.hash.match(/^#comment-([0-9a-f-]{36})$/i)?.[1] ?? null
    return { kind: 'post', postId: parts[1], commentId: comment }
  }
  if (parts[0] === 'people' && parts[1] && parts.length === 2) return { kind: 'profile', slug: parts[1] }
  if (parts[0] === 'organizations' && parts[1] && parts.length === 2 && !url.hash) return { kind: 'organization', slug: parts[1] }
  if (url.pathname === '/network') return { kind: 'network' }
  if (url.pathname === '/jobs/alerts') return { kind: 'jobs' }
  return { kind: 'web', url: url.toString() }
}

export function toMobileNotification(notification: NetworkNotification, origin: string): MobileNotification {
  const preview = notification.postPreview
  return {
    id: notification.id,
    ids: notification.groupIds?.length ? notification.groupIds : [notification.id],
    type: notification.type,
    createdAt: new Date(notification.createdAt).toISOString(),
    read: notification.readAt !== null,
    important: Boolean(notification.important),
    actor: notification.actor ? { slug: notification.actor.slug, fullName: notification.actor.fullName, avatarUrl: notification.actor.avatarUrl ?? null } : null,
    message: notification.message,
    preview: preview && !notification.postUnavailable ? { text: preview.text, imageUrl: preview.mediaType === 'image' ? preview.mediaUrl : null } : null,
    target: notificationTarget(notification, origin),
  }
}

type NotificationQueries = {
  getNotifications: (limit?: number) => Promise<NetworkNotification[]>
  getUnreadNotificationCount: () => Promise<number>
}

export function createMobileNotifications(deps: {
  /** The website's queries (createNotificationQueries) for this member; its unread count must cover MOBILE_NOTIFICATION_TYPES only. */
  queriesFor: (user: AwsVerifiedUser) => NotificationQueries
  markRead: (recipientId: string, ids: string[]) => Promise<number>
  markAllRead: (recipientId: string) => Promise<void>
  /** notifications/repository.ts deleteManyForRecipient: deletes only the recipient's own, answers how many. */
  deleteMany: (recipientId: string, ids: string[]) => Promise<number>
  siteOrigin: () => string
}) {
  return {
    /** GET /api/mobile/v1/notifications[?filter=] */
    async list(user: AwsVerifiedUser, request?: Request) {
      const raw = request ? new URL(request.url).searchParams.get('filter') : null
      const parsedFilter = raw === null ? null : filterParam.safeParse(raw)
      if (parsedFilter && !parsedFilter.success) return mobileError(400, 'invalid_request', 'Choose All, Jobs, My posts, Mentions or Learning.')
      const filter: NotificationFilter = parsedFilter?.data ?? 'all'
      const queries = deps.queriesFor(user)
      const [notifications, unreadCount] = await Promise.all([queries.getNotifications(LIMIT), queries.getUnreadNotificationCount()])
      const origin = deps.siteOrigin()
      const shown = notifications.filter((item) => isMobileNotificationType(item.type) && notificationMatchesFilter(item, filter))
      return mobileJson({ notifications: shown.map((item) => toMobileNotification(item, origin)), unreadCount, filter })
    },

    /** POST /api/mobile/v1/notifications/read */
    async markRead(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = readBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Choose the notifications to mark as read.')
      // Only the member's own notifications change (the repository checks the recipient); others' ids are ignored.
      if ('all' in parsed.data) await deps.markAllRead(user.id)
      else await deps.markRead(user.id, [...new Set(parsed.data.ids)])
      return mobileJson({ unreadCount: await deps.queriesFor(user).getUnreadNotificationCount() })
    },

    /** POST /api/mobile/v1/notifications/delete (H3) */
    async remove(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = deleteBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Invalid notification.')
      const ids = [...new Set(parsed.data.ids)]
      let deleted: number
      try {
        deleted = await deps.deleteMany(user.id, ids)
      } catch {
        return mobileError(500, 'server_error', 'We could not delete this notification. Please try again.')
      }
      // The website's rule (deleteNotifications): if any of them was already gone, say so; the rest are deleted.
      if (deleted < ids.length) {
        return mobileError(404, 'not_found', 'This notification is no longer available. Refresh the page to see your latest notifications.')
      }
      return mobileJson({ deleted, unreadCount: await deps.queriesFor(user).getUnreadNotificationCount() })
    },
  }
}
