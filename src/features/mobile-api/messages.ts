import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { MessageAttachmentAccessResult } from '@/features/messaging/attachment-access'
import { messagingErrorMessage } from '@/features/messaging/errors'
import type { MessagingInboxItem, MessagingMessageDto } from '@/features/messaging/queries'
import { editMessageInputSchema, setMessageReactionInputSchema } from '@/features/messaging/schemas'
import type { EditMessageInput, MessagingCursor, MessagingMessageRow, SendMessageInput } from '@/features/messaging/types'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1): Messages, read and sent with the website's own messaging code (features/messaging) for the
 * member behind the bearer token: "Who can message me", blocks, the safety filter, the recruiter daily limit,
 * idempotent sends (clientMessageId) and read receipts are all the website's.
 *
 * GET    /messages                          the inbox and the unread count
 * POST   /messages { conversationId, clientMessageId, body, replyToMessageId?, attachment? }   send text and/or a file
 * POST   /messages/attachments { conversationId, name, mimeType, size }   a link to upload a file to, before sending
 * POST   /messages/conversations { targetProfileId }   open (or reuse) the conversation with a member
 * GET    /messages/:id[?before=|?after=]    a page of the thread (older with `before`, newer with `after`); every
 *                                          answer carries `newest`, the token to ask for what arrives next. The first
 *                                          page's `conversation` carries `otherReadUpTo` and `otherReadAt` (H4): the
 *                                          website shows "Seen" under each of your messages whose (createdAt, id) is at
 *                                          or before (otherReadAt, otherReadUpTo), time first, else "Sent".
 * POST   /messages/:id/read { messageId }   mark read up to that message
 * DELETE /messages/:id                      delete the conversation for this member only
 * POST   /messages { action: 'edit', messageId, body }   edit a message the member sent (the website's 5-minute
 *                                          window), on the exact text path → { message }
 * POST   /messages/items/:messageId/reaction { emoji | null }   set or clear the member's one emoji reaction → { message }
 * DELETE /messages/items/:messageId         delete a message the member sent, for everyone (the website's "Delete")
 *                                          → { messageId, conversationId }
 * GET    /messages/attachments/:messageId   a short-lived link to an attachment
 *
 * Attachments go as on the website: ask for an upload link, PUT the file there, then send the message with the
 * returned { storagePath, name, mimeType, size }. The server checks the stored file is the member's own, for this
 * conversation, of the type it claims (its first bytes), before the message is sent; a refused or failed send removes it.
 *
 * Sending is the one exact path POST /api/mobile/v1/messages with every id in the JSON body: the only messages path
 * the edge firewall exempts from its cross-site-scripting body rule (agreed with Architecture, Dec 2026). Message
 * text must never be sent to any other path.
 */
export type MobileMessagePerson = { id: string; slug: string | null; fullName: string; headline: string | null; avatarUrl: string | null }
export type MobileConversation = {
  id: string
  other: MobileMessagePerson
  lastMessage: { id: string; body: string; fromViewer: boolean; at: string | null } | null
  unread: boolean
  /** The other member has read up to this message (for "Seen"). */
  otherReadUpTo: string | null
  /** H4: when that message was sent (the read position's time): "Seen" under each of your messages at or before it. */
  otherReadAt: string | null
}
export type MobileMessage = {
  id: string
  clientMessageId: string
  fromViewer: boolean
  body: string
  createdAt: string
  editedAt: string | null
  deleted: boolean
  replyTo: { messageId: string; fromViewer: boolean; body: string; attachmentName: string | null; deleted: boolean } | null
  attachment: { name: string; mimeType: string; size: number; kind: 'image' | 'video' | 'file' } | null
  reactions: { emoji: string; count: number; viewer: boolean }[]
  /** The viewer reported it: the app hides it behind "You reported this message". */
  reportedByViewer: boolean
}

const FALLBACK_NAME = 'Sea N Shore member'
const PAGE_SIZE = 30
const uuid = z.string().uuid()
function newestToken(messages: MessagingMessageDto[], fallback: string | null) {
  const last = messages.at(-1)
  return last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : fallback
}

const cursorSchema = z.object({ createdAt: z.string().datetime(), id: uuid }).strict()

export function encodeCursor(cursor: MessagingCursor) {
  return Buffer.from(JSON.stringify({ createdAt: cursor.createdAt, id: cursor.id })).toString('base64url')
}

export function decodeCursor(value: string): MessagingCursor | null {
  if (value.length > 200) return null
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function toMobileConversation(item: MessagingInboxItem, viewerId: string): MobileConversation {
  return {
    id: item.conversationId,
    other: { id: item.otherProfileId, slug: item.otherSlug ?? null, fullName: item.otherName ?? FALLBACK_NAME, headline: item.otherHeadline, avatarUrl: item.otherAvatarUrl },
    lastMessage: item.lastMessageId
      ? { id: item.lastMessageId, body: item.lastMessageBody ?? '', fromViewer: item.lastMessageSenderId === viewerId, at: item.lastMessageAt }
      : null,
    unread: item.unread,
    otherReadUpTo: item.otherLastReadMessageId,
    otherReadAt: item.otherLastReadAt,
  }
}

export function toMobileMessage(message: MessagingMessageDto, viewerId: string): MobileMessage {
  const deleted = message.deletedAt !== null
  const counts = new Map<string, { count: number; viewer: boolean }>()
  for (const reaction of message.reactions ?? []) {
    const entry = counts.get(reaction.emoji) ?? { count: 0, viewer: false }
    entry.count += 1
    if (reaction.profileId === viewerId) entry.viewer = true
    counts.set(reaction.emoji, entry)
  }
  return {
    id: message.id,
    clientMessageId: message.clientMessageId,
    fromViewer: message.senderProfileId === viewerId,
    body: deleted ? '' : message.body,
    createdAt: message.createdAt,
    editedAt: message.editedAt,
    deleted,
    replyTo: message.replyTo
      ? { messageId: message.replyTo.messageId, fromViewer: message.replyTo.senderProfileId === viewerId, body: message.replyTo.body, attachmentName: message.replyTo.attachmentName, deleted: message.replyTo.deleted }
      : null,
    attachment: message.attachment && !deleted
      ? { name: message.attachment.name, mimeType: message.attachment.mimeType, size: message.attachment.size, kind: message.attachment.kind }
      : null,
    reactions: [...counts].map(([emoji, entry]) => ({ emoji, ...entry })),
    reportedByViewer: message.reportedByViewer === true,
  }
}

type ThreadPage = { messages: MessagingMessageDto[]; nextCursor: MessagingCursor | null }
type Peer = { otherProfileId: string; otherName: string | null; otherHeadline: string | null; otherAvatarUrl: string | null; otherSlug: string | null }

export type MobileMessagesDependencies = {
  queriesFor: (user: AwsVerifiedUser) => {
    getConversationInbox: (options: { limit?: number }) => Promise<MessagingInboxItem[]>
    getUnreadMessageCount: () => Promise<number>
    getConversationThread: (input: unknown) => Promise<ThreadPage>
    getConversationMessagesAfter: (input: unknown) => Promise<ThreadPage>
  }
  peerFor: (user: AwsVerifiedUser, conversationId: string) => Promise<Peer | null>
  /** H4: the other member's read position, for a participant only (messaging/repository.ts findOtherParticipantReadCursor). */
  otherReadCursor: (viewerId: string, conversationId: string) => Promise<{ lastReadMessageId: string | null; lastReadAt: string | null } | null>
  recruiterLine: (conversationId: string, viewerId: string) => Promise<string | null>
  service: {
    startDirectConversation: (actorId: string, targetProfileId: string) => Promise<string>
    sendMessage: (actorId: string, input: SendMessageInput) => Promise<MessagingMessageRow>
    markConversationRead: (actorId: string, conversationId: string, messageId: string) => Promise<boolean>
    deleteConversationForParticipant: (actorId: string, conversationId: string) => Promise<boolean>
    /** The website's edit (sender only, 5-minute window, safety filter): returns the stored row. */
    editMessage: (actorId: string, input: EditMessageInput) => Promise<MessagingMessageRow>
    /** The website's one-emoji reaction (any participant); null clears it. */
    setMessageReaction: (actorId: string, messageId: string, emoji: string | null) => Promise<unknown>
    /** The website's delete for everyone (sender only): the conversation and any attachment left to remove. */
    deleteMessage: (actorId: string, messageId: string) => Promise<{ conversationId: string; attachmentStoragePath?: string | null }>
  }
  /** A message the member may see (a participant of its conversation), or null: features/messaging/repository. */
  findMessage: (profileId: string, messageId: string) => Promise<MessagingMessageRow | null>
  /** Best effort, as the website: removes a deleted message's file from storage. */
  removeAttachment: (storagePath: string) => Promise<void>
  hydrate: (row: MessagingMessageRow) => Promise<MessagingMessageDto>
  countUnread: (viewerId: string) => Promise<number>
  attachment: (user: AwsVerifiedUser, input: { messageId: string; download: boolean }) => Promise<MessageAttachmentAccessResult>
  /** Sending files: the website's own helpers (features/messaging/media.ts and the repository). */
  attachments: {
    isParticipant: (profileId: string, conversationId: string) => Promise<boolean>
    createUpload: (input: { profileId: string; conversationId: string; name: string; mimeType: string; size: number }) => Promise<{
      storagePath: string; name: string; mimeType: string; size: number; kind: 'image' | 'video' | 'file'; uploadUrl: string
    }>
    /** Throws `messaging_attachment_content_mismatch` when the file's bytes aren't its type, anything else when it can't be checked. */
    verify: (input: { profileId: string; conversationId: string; storagePath: string; name: string; mimeType: string; size: number }) => Promise<unknown>
    /** Best effort: removes an uploaded file no message refers to. */
    removeIfUnreferenced: (storagePath: string) => Promise<void>
    /** The website's type and size rules: the error it shows, or null when allowed. */
    policyError: (input: { name: string; mimeType: string; size: number }) => string | null
  }
}

/** A messaging service code as the app's error; anything else is not the member's doing and goes to the 500 path. */
export function mobileMessagingFailure(error: unknown) {
  const code = error instanceof Error ? error.message : ''
  const message = messagingErrorMessage(code)
  switch (code) {
    case 'messaging_not_allowed': return mobileError(403, 'not_permitted', message)
    case 'messaging_recruiter_daily_limit': return mobileError(429, 'limit_reached', message)
    case 'messaging_not_participant':
    case 'messaging_message_not_found':
    case 'messaging_invalid_thread_request':
    case 'messaging_invalid_catchup_request': return mobileError(404, 'not_found', 'This conversation isn’t available.')
    case 'messaging_self_conversation':
    case 'messaging_invalid_message':
    case 'messaging_invalid_reaction': return mobileError(400, 'invalid_request', message)
    case 'messaging_action_not_allowed':
    case 'messaging_edit_window_expired': return mobileError(403, 'not_permitted', message)
    case 'messaging_reply_unavailable':
    case 'messaging_idempotency_conflict': return mobileError(409, 'conflict', message)
    case 'messaging_content_blocked': return mobileError(400, 'content_blocked', message)
  }
  throw error
}

async function guarded(run: () => Promise<Response>) {
  try {
    return await run()
  } catch (error) {
    return mobileMessagingFailure(error)
  }
}

const startBody = z.object({ targetProfileId: uuid }).strict()
const attachmentBody = z.object({
  storagePath: z.string().min(1).max(700),
  name: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(160),
  size: z.number().int().positive().max(100 * 1024 * 1024),
}).strict()
const sendBody = z.object({
  conversationId: uuid,
  clientMessageId: uuid,
  body: z.string().max(5000),
  replyToMessageId: uuid.optional(),
  attachment: attachmentBody.optional(),
}).strict()
const uploadBody = z.object({
  conversationId: uuid,
  name: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(160),
  size: z.number().int().positive(),
}).strict()
const readBody = z.object({ messageId: uuid }).strict()
const editBody = z.object({ action: z.literal('edit'), messageId: z.unknown(), body: z.unknown() }).strict()
const reactionBody = z.object({ emoji: z.unknown() }).strict()
const MESSAGE_UNAVAILABLE = 'This message isn’t available.'

export function createMobileMessages(deps: MobileMessagesDependencies) {
  return {
    async inbox(user: AwsVerifiedUser) {
      const queries = deps.queriesFor(user)
      const [items, unreadCount] = await Promise.all([queries.getConversationInbox({ limit: 100 }), queries.getUnreadMessageCount()])
      return mobileJson({ conversations: items.map((item) => toMobileConversation(item, user.id)), unreadCount })
    },

    async start(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = startBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Choose a member to message.')
      if (parsed.data.targetProfileId === user.id) return mobileError(400, 'invalid_request', messagingErrorMessage('messaging_self_conversation'))
      return guarded(async () => {
        const conversationId = await deps.service.startDirectConversation(user.id, parsed.data.targetProfileId)
        return mobileJson({ conversationId })
      })
    },

    async thread(user: AwsVerifiedUser, conversationId: string, request: Request) {
      if (!uuid.safeParse(conversationId).success) return mobileError(404, 'not_found', 'This conversation isn’t available.')
      const params = new URL(request.url).searchParams
      const before = params.get('before')
      const after = params.get('after')
      if (before !== null && after !== null) return mobileError(400, 'invalid_request', 'Ask for older or newer messages, not both.')
      // `after=` (empty) asks for everything from the start: a conversation that had no messages when it was opened.
      const cursor = before !== null ? decodeCursor(before) : after ? decodeCursor(after) : null
      if ((before !== null || after) && !cursor) return mobileError(400, 'invalid_request', 'This page link has expired. Reload the conversation.')
      const queries = deps.queriesFor(user)

      return guarded(async () => {
        if (after !== null) {
          // Newer messages, for a conversation already on screen (polled while it is open).
          const page = await queries.getConversationMessagesAfter({ conversationId, limit: 50, ...(cursor ? { after: cursor } : {}) })
          return mobileJson({
            messages: page.messages.map((message) => toMobileMessage(message, user.id)),
            newest: newestToken(page.messages, after || null),
            more: page.nextCursor !== null,
          })
        }
        const page = await queries.getConversationThread({ conversationId, limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) })
        const messages = page.messages.map((message) => toMobileMessage(message, user.id))
        if (before !== null) return mobileJson({ messages, older: page.nextCursor ? encodeCursor(page.nextCursor) : null })
        const newest = newestToken(page.messages, null)

        // First page: who the conversation is with, and the recruiter reason line if a recruiter opened it that way.
        const [peer, recruiterLine, readCursor] = await Promise.all([
          deps.peerFor(user, conversationId).catch(() => null),
          deps.recruiterLine(conversationId, user.id).catch(() => null),
          deps.otherReadCursor(user.id, conversationId).catch(() => null),
        ])
        return mobileJson({
          conversation: {
            id: conversationId,
            other: {
              id: peer?.otherProfileId ?? null,
              slug: peer?.otherSlug ?? null,
              fullName: peer?.otherName ?? FALLBACK_NAME,
              headline: peer?.otherHeadline ?? null,
              avatarUrl: peer?.otherAvatarUrl ?? null,
            },
            recruiterLine,
            otherReadUpTo: readCursor?.lastReadMessageId ?? null,
            otherReadAt: readCursor?.lastReadAt ?? null,
          },
          messages,
          older: page.nextCursor ? encodeCursor(page.nextCursor) : null,
          newest,
        })
      })
    },

    async send(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = sendBody.safeParse(body.body)
      if (!parsed.success || (!parsed.data.body.trim() && !parsed.data.attachment)) {
        return mobileError(400, 'invalid_request', 'Enter a message or attach a file before sending.')
      }
      const { attachment, conversationId } = parsed.data
      if (attachment) {
        try {
          await deps.attachments.verify({ profileId: user.id, conversationId, ...attachment })
        } catch (error) {
          return mobileError(400, 'invalid_request', error instanceof Error && error.message === 'messaging_attachment_content_mismatch'
            ? 'This file does not match its type. Choose a real photo, video or document and try again.'
            : 'We could not verify this attachment. Please attach it again.')
        }
      }
      try {
        const row = await deps.service.sendMessage(user.id, {
          conversationId,
          clientMessageId: parsed.data.clientMessageId,
          body: parsed.data.body.trim(),
          ...(parsed.data.replyToMessageId ? { replyToMessageId: parsed.data.replyToMessageId } : {}),
          ...(attachment ? { attachment } : {}),
        })
        const message = await deps.hydrate(row)
        return mobileJson({ message: toMobileMessage(message, user.id), newest: newestToken([message], null) })
      } catch (error) {
        // As the website: a file that didn't make it into a message is removed (never one a message refers to).
        if (attachment) await deps.attachments.removeIfUnreferenced(attachment.storagePath).catch(() => undefined)
        return mobileMessagingFailure(error)
      }
    },

    async upload(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = uploadBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Choose a file to attach.')
      const problem = deps.attachments.policyError(parsed.data)
      if (problem) return mobileError(400, 'invalid_request', problem)
      if (!await deps.attachments.isParticipant(user.id, parsed.data.conversationId)) {
        return mobileError(404, 'not_found', 'This conversation isn’t available.')
      }
      const upload = await deps.attachments.createUpload({ profileId: user.id, ...parsed.data })
      return mobileJson({
        upload: { uploadUrl: upload.uploadUrl, storagePath: upload.storagePath, name: upload.name, mimeType: upload.mimeType, size: upload.size, kind: upload.kind },
      })
    },

    async read(user: AwsVerifiedUser, conversationId: string, request: Request) {
      if (!uuid.safeParse(conversationId).success) return mobileError(404, 'not_found', 'This conversation isn’t available.')
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = readBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Invalid message.')
      return guarded(async () => {
        await deps.service.markConversationRead(user.id, conversationId, parsed.data.messageId)
        return mobileJson({ unreadCount: await deps.countUnread(user.id) })
      })
    },

    async remove(user: AwsVerifiedUser, conversationId: string) {
      if (!uuid.safeParse(conversationId).success) return mobileError(404, 'not_found', 'This conversation isn’t available.')
      return guarded(async () => {
        await deps.service.deleteConversationForParticipant(user.id, conversationId)
        return mobileJson({ ok: true, unreadCount: await deps.countUnread(user.id).catch(() => null) })
      })
    },

    /** POST /messages { action: 'edit', messageId, body }: the message text path, with the id in the body. */
    async edit(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const shape = editBody.safeParse(body.body)
      if (!shape.success) return mobileError(400, 'invalid_request', 'Enter a message before saving.')
      if (typeof shape.data.messageId !== 'string' || !uuid.safeParse(shape.data.messageId).success) return mobileError(404, 'not_found', MESSAGE_UNAVAILABLE)
      // The website's check and words (features/messaging/actions.ts editMessageAction).
      const parsed = editMessageInputSchema.safeParse({ messageId: shape.data.messageId, body: shape.data.body })
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Enter a message before saving.')
      return guarded(async () => {
        const row = await deps.service.editMessage(user.id, parsed.data)
        return mobileJson({ message: toMobileMessage(await deps.hydrate(row), user.id) })
      })
    },

    /** POST /messages/items/:messageId/reaction { emoji }: null clears the member's reaction. */
    async react(user: AwsVerifiedUser, messageId: string, request: Request) {
      if (!uuid.safeParse(messageId).success) return mobileError(404, 'not_found', MESSAGE_UNAVAILABLE)
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const shape = reactionBody.safeParse(body.body)
      const parsed = shape.success ? setMessageReactionInputSchema.safeParse({ messageId, emoji: shape.data.emoji }) : null
      if (!parsed?.success) return mobileError(400, 'invalid_request', messagingErrorMessage('messaging_invalid_reaction'))
      return guarded(async () => {
        await deps.service.setMessageReaction(user.id, messageId, parsed.data.emoji)
        const row = await deps.findMessage(user.id, messageId)
        if (!row) return mobileError(404, 'not_found', MESSAGE_UNAVAILABLE)
        return mobileJson({ message: toMobileMessage(await deps.hydrate(row), user.id) })
      })
    },

    /** DELETE /messages/items/:messageId: the website's "Delete" for a message the member sent. */
    async deleteMessage(user: AwsVerifiedUser, messageId: string) {
      if (!uuid.safeParse(messageId).success) return mobileError(404, 'not_found', MESSAGE_UNAVAILABLE)
      return guarded(async () => {
        const removed = await deps.service.deleteMessage(user.id, messageId)
        if (removed.attachmentStoragePath) await deps.removeAttachment(removed.attachmentStoragePath).catch(() => undefined)
        return mobileJson({ messageId, conversationId: removed.conversationId })
      })
    },

    async attachment(user: AwsVerifiedUser, messageId: string, request: Request) {
      const download = new URL(request.url).searchParams.get('download') === '1'
      const result = await deps.attachment(user, { messageId, download })
      if (!result.ok) return mobileError(404, 'not_found', 'This attachment isn’t available.')
      return mobileJson({ url: result.url, inline: result.inline })
    },
  }
}
