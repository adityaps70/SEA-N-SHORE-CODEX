import { NOTIFICATION_EMAIL_COPY, type ActivityNotificationType, type NotificationEmailKind } from './kinds'
import { DEFAULT_PUBLIC_SITE_URL } from '@/config/public-site'
import { facts, paragraph, person, renderEmailFrame, type FactRow } from '@/features/email-design/frame'

/**
 * Round H (H3): the member activity emails, in the shared email frame (approved design, 2 Jan 2027), plus a text
 * part. Each email names only what the in-app notification already says:
 * the other member's name and what they did. Never a message, comment or post text, and never an email address.
 * The footer and the List-Unsubscribe headers (RFC 8058 one-click) turn off this email's type only.
 */
export const NOTIFICATION_EMAIL_FROM = 'Sea N Shore <notifications@mail.seanshore.in>'

export type RenderedNotificationEmail = {
  subject: string
  text: string
  html: string
  headers: Array<{ Name: string; Value: string }>
}

export function notificationEmailSiteUrl(siteUrl?: string) {
  return (siteUrl || process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_PUBLIC_SITE_URL).trim().replace(/\/+$/, '')
}

export function notificationUnsubscribeLinks(siteUrl: string, token: string) {
  const encoded = encodeURIComponent(token)
  return {
    page: `${siteUrl}/email/notifications/unsubscribe?token=${encoded}`,
    oneClick: `${siteUrl}/api/email/notifications/unsubscribe?token=${encoded}`,
    settings: `${siteUrl}/settings/notifications`,
  }
}

/** A member's display name, on one line and bounded, for subjects and copy. */
export function safeName(value: string | null | undefined) {
  const flat = (value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!flat) return 'A Sea N Shore member'
  return flat.length > 80 ? `${flat.slice(0, 79)}…` : flat
}

function frame(input: {
  siteUrl: string
  kind: NotificationEmailKind
  token: string
  subject: string
  lines: string[]
  action: { label: string; url: string }
  note?: string
  /** The HTML card: header label, preview line, heading and body blocks. The text part keeps `lines` and `note`. */
  design: { area: string; preheader: string; title: string; body: string }
}): RenderedNotificationEmail {
  const links = notificationUnsubscribeLinks(input.siteUrl, input.token)
  const turnOff = NOTIFICATION_EMAIL_COPY[input.kind].turnOff
  const footer = 'You get this email because of your email settings on Sea N Shore.'
  const html = renderEmailFrame({
    siteUrl: input.siteUrl,
    area: input.design.area,
    preheader: input.design.preheader,
    title: input.design.title,
    body: input.design.body,
    cta: [input.action.label, input.action.url],
    why: footer,
    unsubscribe: { label: turnOff, url: links.page, settingsUrl: links.settings },
  })
  const text = [
    ...input.lines,
    ...(input.note ? [input.note] : []),
    `${input.action.label}: ${input.action.url}`,
    `${footer} Turn off ${turnOff}: ${links.page}`,
    `Or choose your emails in Settings: ${links.settings}`,
  ].join('\n\n')
  return {
    subject: input.subject,
    text,
    html,
    headers: [
      { Name: 'List-Unsubscribe', Value: `<${links.oneClick}>` },
      { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
    ],
  }
}

/** `did` is the subject and text wording; `card` and `title` are the approved design's person card and heading. */
const ACTIVITY_COPY: Record<ActivityNotificationType, { kind: Exclude<NotificationEmailKind, 'messages'>; did: string; card: string; title: string; action: string }> = {
  connection_request: { kind: 'connection_requests', did: 'wants to connect with you on Sea N Shore', card: 'wants to connect with you', title: 'New connection request', action: 'See the request' },
  post_comment: { kind: 'comments', did: 'commented on your post', card: 'commented on your post', title: 'New comment on your post', action: 'View the comment' },
  comment_reply: { kind: 'comments', did: 'replied to your comment', card: 'replied to your comment', title: 'New reply to your comment', action: 'View the reply' },
  post_mention: { kind: 'mentions', did: 'mentioned you in a post', card: 'mentioned you in a post', title: 'You were mentioned in a post', action: 'View the post' },
  comment_mention: { kind: 'mentions', did: 'mentioned you in a comment', card: 'mentioned you in a comment', title: 'You were mentioned in a comment', action: 'View the comment' },
  photo_tag: { kind: 'mentions', did: 'tagged you in a photo', card: 'tagged you in a photo', title: 'You were tagged in a photo', action: 'View the photo' },
}

export function activityKindFor(type: ActivityNotificationType) {
  return ACTIVITY_COPY[type].kind
}

function activityPath(input: { type: ActivityNotificationType; postId: string | null; commentId: string | null }) {
  if (input.type === 'connection_request') return '/network?tab=requests'
  if (!input.postId) return '/notifications'
  const base = `/posts/${encodeURIComponent(input.postId)}`
  return input.commentId && input.type !== 'photo_tag' && input.type !== 'post_mention' ? `${base}#comment-${encodeURIComponent(input.commentId)}` : base
}

/** One email for one connection request, comment, reply, mention or photo tag. */
export function activityEmail(input: {
  type: ActivityNotificationType
  actorName: string | null
  postId: string | null
  commentId: string | null
  token: string
  siteUrl?: string
}): RenderedNotificationEmail {
  const siteUrl = notificationEmailSiteUrl(input.siteUrl)
  const copy = ACTIVITY_COPY[input.type]
  const name = safeName(input.actorName)
  return frame({
    siteUrl,
    kind: copy.kind,
    token: input.token,
    subject: `${name} ${copy.did}`,
    lines: [`${name} ${copy.did}.`],
    action: { label: copy.action, url: `${siteUrl}${activityPath(input)}` },
    design: { area: 'Network', preheader: `${name} ${copy.card}`, title: copy.title, body: person(name, copy.card) },
  })
}

function listNames(names: readonly string[], total: number) {
  const shown = names.slice(0, 3).map(safeName)
  const others = Math.max(0, total - shown.length)
  if (!shown.length) return ''
  if (others > 0) return `${shown.join(', ')} and ${others} other${others === 1 ? '' : 's'}`
  if (shown.length === 1) return shown[0]!
  return `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
}

/**
 * The hourly unread messages digest. Privacy: it says how many unread messages there are and who sent them, never
 * what they say. Messages are private, can be edited or deleted on Sea N Shore, and an email cannot be taken back.
 */
export function messageDigestEmail(input: {
  unreadCount: number
  conversationCount: number
  senderNames: readonly string[]
  senderCount: number
  token: string
  siteUrl?: string
}): RenderedNotificationEmail {
  const siteUrl = notificationEmailSiteUrl(input.siteUrl)
  const count = Math.max(1, Math.floor(input.unreadCount))
  const conversations = Math.max(1, Math.floor(input.conversationCount))
  const from = listNames(input.senderNames, Math.max(input.senderCount, input.senderNames.length))
  const messages = `${count} unread message${count === 1 ? '' : 's'}`
  const subject = `You have ${messages} on Sea N Shore`
  const line = from
    ? `You have ${messages}${conversations > 1 ? ` in ${conversations} conversations` : ''} from ${from}.`
    : `You have ${messages}${conversations > 1 ? ` in ${conversations} conversations` : ''}.`
  const note = 'For your privacy, message text is never included in emails. We send at most one of these an hour.'
  const rows: FactRow[] = [['Unread messages', String(count), true], ['Conversations', String(conversations)]]
  if (from) rows.push(['From', from])
  return frame({
    siteUrl,
    kind: 'messages',
    token: input.token,
    subject,
    lines: [line],
    note,
    action: { label: 'Open Messages', url: `${siteUrl}/messages` },
    design: {
      area: 'Messages',
      preheader: from ? `From ${from}` : line,
      title: `You have ${messages}`,
      body: facts(rows) + paragraph(note, { size: 14, color: '#5a7180' }),
    },
  })
}
