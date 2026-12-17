import { NOTIFICATION_EMAIL_KINDS, type NotificationEmailKind } from '@/features/notification-emails/kinds'

/**
 * App push notifications (migration 0124): the same four kinds as the activity emails, each with its own switch in
 * member_preferences (on by default). Client-safe: no server imports.
 */
export const PUSH_KINDS = NOTIFICATION_EMAIL_KINDS
export type PushKind = NotificationEmailKind

export function isPushKind(value: unknown): value is PushKind {
  return (PUSH_KINDS as readonly unknown[]).includes(value)
}

/** The member_preferences column for each kind. Fixed strings only: never built from input. */
export const PUSH_COLUMNS: Record<PushKind, string> = {
  messages: 'push_messages',
  connection_requests: 'push_connection_requests',
  comments: 'push_comments',
  mentions: 'push_mentions',
}

export const PUSH_DEFAULTS: Record<PushKind, boolean> = { messages: true, connection_requests: true, comments: true, mentions: true }

/** Settings › Notifications in the app. */
export const PUSH_COPY: Record<PushKind, { title: string; description: string }> = {
  messages: { title: 'Messages', description: 'Who sent you a message. The message itself is never shown.' },
  connection_requests: { title: 'Connection requests', description: 'When someone asks to connect with you.' },
  comments: { title: 'Comments', description: 'When someone comments on your post or replies to your comment.' },
  mentions: { title: 'Mentions and tags', description: 'When someone mentions you or tags you in a photo.' },
}

/**
 * The lock-screen text: the other member's name and what happened, never a message's or comment's words (owner,
 * 18 Dec 2026).
 */
export function pushBody(type: string, name: string | null) {
  const who = name?.trim() || 'Someone'
  switch (type) {
    case 'message':
      return `${who} sent you a message`
    case 'connection_request':
      return `${who} wants to connect`
    case 'post_comment':
      return `${who} commented on your post`
    case 'comment_reply':
      return `${who} replied to your comment`
    case 'post_mention':
      return `${who} mentioned you in a post`
    case 'comment_mention':
      return `${who} mentioned you in a comment`
    case 'photo_tag':
      return `${who} tagged you in a photo`
    default:
      return null
  }
}

/** Where a tap on the push takes the member in the app. */
export type PushTarget =
  | { kind: 'conversation'; conversationId: string }
  | { kind: 'post'; postId: string; commentId: string | null }
  | { kind: 'network' }

/** Android notification channels the app creates (members can mute each in Android settings). */
export function pushChannel(kind: PushKind) {
  return kind === 'messages' ? 'messages' : 'activity'
}
