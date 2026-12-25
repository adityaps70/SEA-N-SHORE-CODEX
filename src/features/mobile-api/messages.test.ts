import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { MessagingInboxItem, MessagingMessageDto } from '@/features/messaging/queries'
import type { MessagingMessageRow } from '@/features/messaging/types'
import { createMobileMessages, decodeCursor, encodeCursor, toMobileMessage, type MobileMessagesDependencies } from './messages'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const otherId = '00000000-0000-4000-8000-000000000002'
const conversationId = '00000000-0000-4000-8000-0000000000c1'
const messageId = '00000000-0000-4000-8000-0000000000a1'
const clientMessageId = '00000000-0000-4000-8000-0000000000b1'

function dto(overrides: Partial<MessagingMessageDto> = {}): MessagingMessageDto {
  return {
    id: messageId, conversationId, senderProfileId: otherId, clientMessageId, body: 'Fair winds',
    createdAt: '2026-12-14T08:00:00.000Z', editedAt: null, deletedAt: null, replyTo: null, attachment: null, reactions: [],
    ...overrides,
  }
}

const inboxItem: MessagingInboxItem = {
  conversationId, otherProfileId: otherId, otherName: 'Anna Rao', otherHeadline: 'Chief Officer', otherAvatarUrl: null, otherSlug: 'anna',
  lastMessageId: messageId, lastMessageBody: 'See you aboard', lastMessageSenderId: viewer.id, lastMessageAt: '2026-12-14T08:00:00.000Z',
  otherLastReadMessageId: messageId, otherLastReadAt: '2026-12-14T08:01:00.000Z', unread: true,
}

function setup(overrides: Partial<MobileMessagesDependencies> = {}) {
  const queries = {
    getConversationInbox: vi.fn(async () => [inboxItem]),
    getUnreadMessageCount: vi.fn(async () => 3),
    getConversationThread: vi.fn(async () => ({ messages: [dto()], nextCursor: null as { createdAt: string; id: string } | null })),
    getConversationMessagesAfter: vi.fn(async () => ({ messages: [] as MessagingMessageDto[], nextCursor: null })),
  }
  const service = {
    startDirectConversation: vi.fn(async () => conversationId),
    sendMessage: vi.fn(async () => ({ id: messageId }) as MessagingMessageRow),
    markConversationRead: vi.fn(async () => true),
    deleteConversationForParticipant: vi.fn(async () => true),
    editMessage: vi.fn(async () => ({ id: messageId }) as MessagingMessageRow),
    setMessageReaction: vi.fn(async () => true),
    deleteMessage: vi.fn(async () => ({ conversationId, attachmentStoragePath: null as string | null })),
  }
  const deps: MobileMessagesDependencies = {
    queriesFor: vi.fn(() => queries),
    peerFor: vi.fn(async () => ({ otherProfileId: otherId, otherName: 'Anna Rao', otherHeadline: 'Chief Officer', otherAvatarUrl: null, otherSlug: 'anna' })),
    recruiterLine: vi.fn(async () => null),
    otherReadCursor: vi.fn(async () => ({ lastReadMessageId: messageId, lastReadAt: '2026-12-14T08:00:00.000Z' })),
    service,
    hydrate: vi.fn(async () => dto({ senderProfileId: viewer.id, body: 'On my way' })),
    countUnread: vi.fn(async () => 2),
    findMessage: vi.fn(async () => ({ id: messageId }) as MessagingMessageRow),
    removeAttachment: vi.fn(async () => undefined),
    attachment: vi.fn(async () => ({ ok: true as const, url: 'https://files.example/signed', inline: true })),
    attachments: {
      isParticipant: vi.fn(async () => true),
      createUpload: vi.fn(async (input: { profileId: string; conversationId: string; name: string; mimeType: string; size: number }) => ({
        storagePath: `messages/${input.profileId}/${input.conversationId}/obj.jpg`, name: input.name, mimeType: input.mimeType, size: input.size,
        kind: 'image' as const, uploadUrl: 'https://uploads.example/put',
      })),
      verify: vi.fn(async () => undefined),
      removeIfUnreferenced: vi.fn(async () => undefined),
      policyError: vi.fn((input: { mimeType: string }) => input.mimeType === 'application/x-msdownload' ? 'Choose a supported photo, video, PDF, Office document, text, CSV, or ZIP file.' : null),
    },
    ...overrides,
  }
  return { messages: createMobileMessages(deps), deps, queries, service }
}

const url = (path: string) => `https://example.test/api/mobile/v1/messages${path}`
const json = (path: string, body: unknown, method = 'POST') => new Request(url(path), { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('mobile messages: inbox and start', () => {
  it('lists conversations for the bearer member with the unread count', async () => {
    const { messages, deps } = setup()
    const response = await messages.inbox(viewer)
    expect(deps.queriesFor).toHaveBeenCalledWith(viewer)
    expect(await response.json()).toEqual({
      conversations: [{
        id: conversationId,
        other: { id: otherId, slug: 'anna', fullName: 'Anna Rao', headline: 'Chief Officer', avatarUrl: null },
        lastMessage: { id: messageId, body: 'See you aboard', fromViewer: true, at: '2026-12-14T08:00:00.000Z' },
        unread: true,
        otherReadUpTo: messageId,
        otherReadAt: '2026-12-14T08:01:00.000Z',
      }],
      unreadCount: 3,
    })
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it('opens a conversation, refuses yourself and strangers’ settings with the website’s words', async () => {
    const { messages, service } = setup()
    expect(await (await messages.start(viewer, json('', { targetProfileId: otherId }))).json()).toEqual({ conversationId })
    expect(service.startDirectConversation).toHaveBeenCalledWith(viewer.id, otherId)

    expect((await messages.start(viewer, json('', { targetProfileId: viewer.id }))).status).toBe(400)
    expect((await messages.start(viewer, json('', { targetProfileId: otherId, contact: { reason: 'open_to_recruiters' } }))).status).toBe(400)

    service.startDirectConversation.mockRejectedValueOnce(new Error('messaging_not_allowed'))
    const refused = await messages.start(viewer, json('', { targetProfileId: otherId }))
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: { code: 'not_permitted', message: 'This member isn’t accepting messages from you.' } })
  })
})

describe('mobile messages: thread', () => {
  it('returns the first page with the other member, the recruiter line and paging tokens', async () => {
    const older = { createdAt: '2026-12-13T08:00:00.000Z', id: otherId }
    const { messages, queries, deps } = setup()
    queries.getConversationThread.mockResolvedValueOnce({ messages: [dto()], nextCursor: older })
    vi.mocked(deps.recruiterLine).mockResolvedValueOnce('Contacted because you applied to Second Officer')
    const body = await (await messages.thread(viewer, conversationId, new Request(url(`/${conversationId}`)))).json()
    expect(queries.getConversationThread).toHaveBeenCalledWith({ conversationId, limit: 30 })
    expect(body.conversation).toEqual({
      id: conversationId,
      other: { id: otherId, slug: 'anna', fullName: 'Anna Rao', headline: 'Chief Officer', avatarUrl: null },
      recruiterLine: 'Contacted because you applied to Second Officer',
      otherReadUpTo: messageId,
      otherReadAt: '2026-12-14T08:00:00.000Z',
    })
    expect(deps.otherReadCursor).toHaveBeenCalledWith(viewer.id, conversationId)
    expect(body.messages[0]).toMatchObject({ id: messageId, fromViewer: false, body: 'Fair winds' })
    expect(decodeCursor(body.older)).toEqual(older)
    expect(decodeCursor(body.newest)).toEqual({ createdAt: '2026-12-14T08:00:00.000Z', id: messageId })
  })

  it('answers no read position when the other member has read nothing or it can’t be read (H4)', async () => {
    for (const cursor of [async () => null, async () => ({ lastReadMessageId: null, lastReadAt: null }), async () => { throw new Error('db down') }]) {
      const { messages } = setup({ otherReadCursor: vi.fn(cursor) })
      const response = await messages.thread(viewer, conversationId, new Request(url(`/${conversationId}`)))
      expect(response.status).toBe(200)
      expect((await response.json()).conversation).toMatchObject({ otherReadUpTo: null, otherReadAt: null })
    }
  })

  it('adds the read position only to the first page, never to older or newer pages (H4)', async () => {
    const { messages, deps } = setup()
    const token = encodeCursor({ createdAt: '2026-12-13T08:00:00.000Z', id: otherId })
    for (const query of [`?before=${token}`, `?after=${token}`]) {
      const body = await (await messages.thread(viewer, conversationId, new Request(url(`/${conversationId}${query}`)))).json()
      expect(body).not.toHaveProperty('conversation')
      expect(JSON.stringify(body)).not.toContain('otherRead')
    }
    expect(deps.otherReadCursor).not.toHaveBeenCalled()
  })

  it('pages older with before= and polls newer with after=', async () => {
    const { messages, queries } = setup()
    const token = encodeCursor({ createdAt: '2026-12-13T08:00:00.000Z', id: otherId })
    const older = await (await messages.thread(viewer, conversationId, new Request(url(`/${conversationId}?before=${token}`)))).json()
    expect(queries.getConversationThread).toHaveBeenLastCalledWith({ conversationId, limit: 30, cursor: { createdAt: '2026-12-13T08:00:00.000Z', id: otherId } })
    expect(older).not.toHaveProperty('conversation')

    const newer = await (await messages.thread(viewer, conversationId, new Request(url(`/${conversationId}?after=${token}`)))).json()
    expect(queries.getConversationMessagesAfter).toHaveBeenLastCalledWith({ conversationId, limit: 50, after: { createdAt: '2026-12-13T08:00:00.000Z', id: otherId } })
    expect(newer).toEqual({ messages: [], newest: token, more: false })

    await messages.thread(viewer, conversationId, new Request(url(`/${conversationId}?after=`)))
    expect(queries.getConversationMessagesAfter).toHaveBeenLastCalledWith({ conversationId, limit: 50 })
  })

  it('refuses bad ids and tokens, and hides conversations the member is not in', async () => {
    const { messages, queries } = setup()
    expect((await messages.thread(viewer, 'nope', new Request(url('/nope')))).status).toBe(404)
    expect((await messages.thread(viewer, conversationId, new Request(url(`/${conversationId}?before=junk`)))).status).toBe(400)
    expect((await messages.thread(viewer, conversationId, new Request(url(`/${conversationId}?before=a&after=b`)))).status).toBe(400)
    queries.getConversationThread.mockRejectedValueOnce(new Error('messaging_not_participant'))
    const hidden = await messages.thread(viewer, conversationId, new Request(url(`/${conversationId}`)))
    expect(hidden.status).toBe(404)
    expect((await hidden.json()).error.code).toBe('not_found')
  })

  it('lets unexpected errors through to the route wrapper', async () => {
    const { messages, queries } = setup()
    queries.getConversationThread.mockRejectedValueOnce(new Error('connection reset'))
    await expect(messages.thread(viewer, conversationId, new Request(url(`/${conversationId}`)))).rejects.toThrow('connection reset')
  })
})

describe('mobile messages: send, read, delete, attachments', () => {
  it('sends text as the bearer member and returns the stored message', async () => {
    const { messages, service } = setup()
    const response = await messages.send(viewer, json('', { conversationId, clientMessageId, body: 'On my way', replyToMessageId: messageId }))
    expect(service.sendMessage).toHaveBeenCalledWith(viewer.id, { conversationId, clientMessageId, body: 'On my way', replyToMessageId: messageId })
    const body = await response.json()
    expect(body.message).toMatchObject({ fromViewer: true, body: 'On my way' })
    expect(typeof body.newest).toBe('string')
  })

  it('refuses empty text, attachments, unknown fields and a missing or bad conversation id before the service', async () => {
    const { messages, service } = setup()
    for (const body of [
      { conversationId, clientMessageId, body: '   ' },
      { conversationId, clientMessageId, body: 'hi', attachment: { storagePath: 'x', name: 'a', mimeType: 'image/png', size: 1, url: 'https://elsewhere' } },
      { conversationId, clientMessageId, body: '', attachment: { storagePath: 'x', name: 'a', mimeType: 'image/png', size: 0 } },
      { conversationId, clientMessageId: 'nope', body: 'hi' },
      { conversationId, clientMessageId, body: 'x'.repeat(5001) },
      { clientMessageId, body: 'no conversation' },
      { conversationId: 'nope', clientMessageId, body: 'hi' },
    ]) {
      expect((await messages.send(viewer, json('', body))).status).toBe(400)
    }
    expect(service.sendMessage).not.toHaveBeenCalled()
  })

  it.each([
    ['messaging_content_blocked', 400, 'content_blocked'],
    ['messaging_reply_unavailable', 409, 'conflict'],
    ['messaging_idempotency_conflict', 409, 'conflict'],
    ['messaging_recruiter_daily_limit', 429, 'limit_reached'],
    ['messaging_not_participant', 404, 'not_found'],
  ])('answers %s as %i %s', async (code, status, mobileCode) => {
    const { messages, service } = setup()
    service.sendMessage.mockRejectedValueOnce(new Error(code))
    const response = await messages.send(viewer, json('', { conversationId, clientMessageId, body: 'hello' }))
    expect(response.status).toBe(status)
    expect((await response.json()).error.code).toBe(mobileCode)
  })

  it('marks read and returns the unread count; deletes for this member only', async () => {
    const { messages, service } = setup()
    expect(await (await messages.read(viewer, conversationId, json(`/${conversationId}/read`, { messageId }))).json()).toEqual({ unreadCount: 2 })
    expect(service.markConversationRead).toHaveBeenCalledWith(viewer.id, conversationId, messageId)
    expect(await (await messages.remove(viewer, conversationId)).json()).toEqual({ ok: true, unreadCount: 2 })
    expect(service.deleteConversationForParticipant).toHaveBeenCalledWith(viewer.id, conversationId)
  })

  it('gives a link to an attachment only through the website’s participant check', async () => {
    const { messages, deps } = setup()
    expect(await (await messages.attachment(viewer, messageId, new Request(url(`/attachments/${messageId}?download=1`)))).json())
      .toEqual({ url: 'https://files.example/signed', inline: true })
    expect(deps.attachment).toHaveBeenCalledWith(viewer, { messageId, download: true })
    vi.mocked(deps.attachment).mockResolvedValueOnce({ ok: false, status: 404 })
    expect((await messages.attachment(viewer, messageId, new Request(url(`/attachments/${messageId}`)))).status).toBe(404)
  })
})

describe('mobile messages: sending files', () => {
  const file = { storagePath: `messages/${viewer.id}/${conversationId}/obj.jpg`, name: 'certificate.jpg', mimeType: 'image/jpeg', size: 120_000 }

  it('gives a participant an upload link for an allowed file, and nobody else', async () => {
    const { messages, deps } = setup()
    const response = await messages.upload(viewer, json('/attachments', { conversationId, name: 'certificate.jpg', mimeType: 'image/jpeg', size: 120_000 }))
    expect(await response.json()).toEqual({ upload: { uploadUrl: 'https://uploads.example/put', ...file, kind: 'image' } })
    expect(deps.attachments.createUpload).toHaveBeenCalledWith({ profileId: viewer.id, conversationId, name: 'certificate.jpg', mimeType: 'image/jpeg', size: 120_000 })

    const refused = await messages.upload(viewer, json('/attachments', { conversationId, name: 'setup.exe', mimeType: 'application/x-msdownload', size: 10 }))
    expect(refused.status).toBe(400)
    expect((await refused.json()).error.message).toBe('Choose a supported photo, video, PDF, Office document, text, CSV, or ZIP file.')
    vi.mocked(deps.attachments.isParticipant).mockResolvedValueOnce(false)
    expect((await messages.upload(viewer, json('/attachments', { conversationId, name: 'a.jpg', mimeType: 'image/jpeg', size: 1 }))).status).toBe(404)
    for (const body of [{ conversationId, name: 'a.jpg', mimeType: 'image/jpeg' }, { conversationId: 'nope', name: 'a.jpg', mimeType: 'image/jpeg', size: 1 }, { conversationId, name: 'a.jpg', mimeType: 'image/jpeg', size: 1, storagePath: 'mine' }]) {
      expect((await messages.upload(viewer, json('/attachments', body))).status).toBe(400)
    }
    expect(deps.attachments.createUpload).toHaveBeenCalledTimes(1)
  })

  it('sends a file with or without text once the stored file checks out', async () => {
    const { messages, deps, service } = setup()
    expect((await messages.send(viewer, json('', { conversationId, clientMessageId, body: '', attachment: file }))).status).toBe(200)
    expect(deps.attachments.verify).toHaveBeenCalledWith({ profileId: viewer.id, conversationId, ...file })
    expect(service.sendMessage).toHaveBeenCalledWith(viewer.id, { conversationId, clientMessageId, body: '', attachment: file })
    expect(deps.attachments.removeIfUnreferenced).not.toHaveBeenCalled()
  })

  it('refuses a file that isn’t what it claims (the website’s words) and removes one a failed send left', async () => {
    const { messages, deps, service } = setup()
    vi.mocked(deps.attachments.verify).mockRejectedValueOnce(new Error('messaging_attachment_content_mismatch'))
    const mismatch = await messages.send(viewer, json('', { conversationId, clientMessageId, body: '', attachment: file }))
    expect(mismatch.status).toBe(400)
    expect((await mismatch.json()).error.message).toBe('This file does not match its type. Choose a real photo, video or document and try again.')
    vi.mocked(deps.attachments.verify).mockRejectedValueOnce(new Error('messaging_attachment_not_found'))
    expect((await (await messages.send(viewer, json('', { conversationId, clientMessageId, body: '', attachment: file }))).json()).error.message)
      .toBe('We could not verify this attachment. Please attach it again.')
    expect(service.sendMessage).not.toHaveBeenCalled()

    service.sendMessage.mockRejectedValueOnce(new Error('messaging_not_allowed'))
    expect((await messages.send(viewer, json('', { conversationId, clientMessageId, body: 'hi', attachment: file }))).status).toBe(403)
    expect(deps.attachments.removeIfUnreferenced).toHaveBeenCalledWith(file.storagePath)
  })
})

describe('message shape', () => {
  it('blanks deleted messages, groups reactions, and never sends storage paths or attachment URLs', () => {
    const message = toMobileMessage(dto({
      senderProfileId: viewer.id,
      attachment: { name: 'cert.pdf', mimeType: 'application/pdf', size: 1200, url: '/api/messages/attachments/x', kind: 'file' },
      reactions: [{ profileId: viewer.id, emoji: '👍' }, { profileId: otherId, emoji: '👍' }, { profileId: otherId, emoji: '⚓' }],
      reportedByViewer: true,
    }), viewer.id)
    expect(message).toMatchObject({
      fromViewer: true,
      attachment: { name: 'cert.pdf', mimeType: 'application/pdf', size: 1200, kind: 'file' },
      reactions: [{ emoji: '👍', count: 2, viewer: true }, { emoji: '⚓', count: 1, viewer: false }],
      reportedByViewer: true,
    })
    expect(JSON.stringify(message)).not.toContain('/api/messages/attachments')
    expect(toMobileMessage(dto({ deletedAt: '2026-12-14T09:00:00.000Z', attachment: { name: 'a', mimeType: 'image/png', size: 1, url: 'u', kind: 'image' } }), viewer.id))
      .toMatchObject({ deleted: true, body: '', attachment: null })
  })
})

describe('mobile messages: edit, react, delete (batch 3)', () => {
  const editRequest = (body: unknown) => json('', body)

  it('edits a message the member sent and returns it as stored', async () => {
    const { messages, service, deps } = setup({ hydrate: vi.fn(async () => dto({ senderProfileId: viewer.id, body: 'Edited', editedAt: '2026-12-14T08:02:00.000Z' })) })
    const response = await messages.edit(viewer, editRequest({ action: 'edit', messageId, body: '  Edited  ' }))
    expect(response.status).toBe(200)
    expect(service.editMessage).toHaveBeenCalledWith(viewer.id, { messageId, body: 'Edited' })
    expect(deps.hydrate).toHaveBeenCalled()
    const { message } = await response.json()
    expect(message).toMatchObject({ id: messageId, body: 'Edited', fromViewer: true, editedAt: '2026-12-14T08:02:00.000Z' })
  })

  it('refuses empty text, unknown fields and bad ids before the service, with the website’s words', async () => {
    const { messages, service } = setup()
    const empty = await messages.edit(viewer, editRequest({ action: 'edit', messageId, body: '   ' }))
    expect(empty.status).toBe(400)
    expect((await empty.json()).error.message).toBe('Enter a message before saving.')
    expect((await messages.edit(viewer, editRequest({ action: 'edit', messageId, body: 'x'.repeat(5001) }))).status).toBe(400)
    expect((await messages.edit(viewer, editRequest({ action: 'edit', messageId, body: 'Hi', conversationId }))).status).toBe(400)
    expect((await messages.edit(viewer, editRequest({ action: 'edit', messageId: 'nope', body: 'Hi' }))).status).toBe(404)
    expect(service.editMessage).not.toHaveBeenCalled()
  })

  it('answers the website’s refusals: someone else’s message, the 5-minute window, the safety filter, a gone message', async () => {
    const cases: Array<[string, number, string]> = [
      ['messaging_action_not_allowed', 403, 'You can only edit or remove messages you sent.'],
      ['messaging_edit_window_expired', 403, 'Messages can only be edited within 5 minutes of sending.'],
      ['messaging_content_blocked', 400, 'This message wasn’t sent because it appears to break Sea N Shore’s community safety rules. Please change it and try again.'],
      ['messaging_message_not_found', 404, 'This conversation isn’t available.'],
    ]
    for (const [code, status, message] of cases) {
      const { messages, service } = setup()
      service.editMessage.mockRejectedValueOnce(new Error(code))
      const response = await messages.edit(viewer, editRequest({ action: 'edit', messageId, body: 'Hi' }))
      expect(response.status).toBe(status)
      expect((await response.json()).error.message).toBe(message)
    }
    const { messages, service } = setup()
    service.editMessage.mockRejectedValueOnce(new Error('database down'))
    await expect(messages.edit(viewer, editRequest({ action: 'edit', messageId, body: 'Hi' }))).rejects.toThrow('database down')
  })

  it('sets and clears one emoji reaction, returning the message with its reactions', async () => {
    const reacted = dto({ reactions: [{ emoji: '👍', profileId: viewer.id }, { emoji: '👍', profileId: otherId }] as MessagingMessageDto['reactions'] })
    const { messages, service, deps } = setup({ hydrate: vi.fn(async () => reacted) })
    const response = await messages.react(viewer, messageId, json(`/items/${messageId}/reaction`, { emoji: '👍' }))
    expect(response.status).toBe(200)
    expect(service.setMessageReaction).toHaveBeenCalledWith(viewer.id, messageId, '👍')
    expect(deps.findMessage).toHaveBeenCalledWith(viewer.id, messageId)
    expect((await response.json()).message.reactions).toEqual([{ emoji: '👍', count: 2, viewer: true }])

    await messages.react(viewer, messageId, json(`/items/${messageId}/reaction`, { emoji: null }))
    expect(service.setMessageReaction).toHaveBeenLastCalledWith(viewer.id, messageId, null)
  })

  it('refuses more than one emoji, text, a missing field and a bad id before the service', async () => {
    const { messages, service } = setup()
    for (const body of [{ emoji: '👍👍' }, { emoji: 'ok' }, {}, { emoji: '👍', messageId }]) {
      const response = await messages.react(viewer, messageId, json('/items/x/reaction', body))
      expect(response.status).toBe(400)
      expect((await response.json()).error.message).toBe('Choose one emoji reaction.')
    }
    expect((await messages.react(viewer, 'nope', json('/items/nope/reaction', { emoji: '👍' }))).status).toBe(404)
    expect(service.setMessageReaction).not.toHaveBeenCalled()
  })

  it('hides a message the member can’t see (404), never 401', async () => {
    const { messages, service } = setup()
    service.setMessageReaction.mockRejectedValueOnce(new Error('messaging_message_not_found'))
    expect((await messages.react(viewer, messageId, json('/items/x/reaction', { emoji: '👍' }))).status).toBe(404)
  })

  it('deletes a message the member sent and removes its file, best effort', async () => {
    const { messages, service, deps } = setup()
    service.deleteMessage.mockResolvedValueOnce({ conversationId, attachmentStoragePath: 'messages/a/b/file.pdf' })
    vi.mocked(deps.removeAttachment).mockRejectedValueOnce(new Error('storage down'))
    const response = await messages.deleteMessage(viewer, messageId)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ messageId, conversationId })
    expect(service.deleteMessage).toHaveBeenCalledWith(viewer.id, messageId)
    expect(deps.removeAttachment).toHaveBeenCalledWith('messages/a/b/file.pdf')
  })

  it('refuses deleting someone else’s message (403) and a bad id (404)', async () => {
    const { messages, service } = setup()
    service.deleteMessage.mockRejectedValueOnce(new Error('messaging_action_not_allowed'))
    const response = await messages.deleteMessage(viewer, messageId)
    expect(response.status).toBe(403)
    expect((await response.json()).error.message).toBe('You can only edit or remove messages you sent.')
    expect((await messages.deleteMessage(viewer, 'nope')).status).toBe(404)
  })
})
