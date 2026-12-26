import { execFileSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import type { ActivityDetails } from '@/features/notification-emails/sending'
import type { ExpoPushClient, ExpoPushMessage, ExpoTicket } from './expo-client'
import { ExpoPushError } from './expo-client'
import { pushBody } from './kinds'
import { mobilePushLogLine } from './log-line'
import type { MobilePushRepository, PushDelivery } from './repository'
import { createMobilePushWorker, MESSAGE_PUSHES_PER_HOUR, PUSHES_PER_HOUR, skipReasonCode } from './worker'

const RECIPIENT = '00000000-0000-4000-8000-000000000001'
const TOKEN_A = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]'
const TOKEN_B = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]'

function delivery(overrides: Partial<PushDelivery> = {}): PushDelivery {
  return {
    id: 'p1', recipientId: RECIPIENT, kind: 'comments', notificationId: 'n1', payload: null,
    recipientActive: true, kindEnabled: true, sentLastHour: 0, stale: false, sourceCreatedAt: null, ...overrides,
  }
}

const comment: ActivityDetails = {
  type: 'post_comment', postId: 'post-1', commentId: 'c-1', actorId: 'actor-1', actorName: 'Arjun Mehta',
  actorActive: true, read: false, blocked: false, contentAvailable: true,
}

function setup(options: { deliveries?: PushDelivery[]; details?: ActivityDetails | null; tickets?: (messages: ExpoPushMessage[]) => ExpoTicket[]; sendError?: Error; enabled?: boolean } = {}) {
  const repository = {
    enqueueActivity: vi.fn(async () => 1),
    enqueueMessages: vi.fn(async () => 1),
    claimBatch: vi.fn(async () => options.deliveries ?? [delivery()]),
    liveDevices: vi.fn(async () => [{ token: TOKEN_A, platform: 'android' }, { token: TOKEN_B, platform: 'ios' }]),
    messageDetails: vi.fn(async () => ({ senderName: 'Rahul Sharma', senderActive: true, blocked: false, muted: false, unread: true })),
    markSent: vi.fn(async () => undefined),
    markSkipped: vi.fn(async () => undefined),
    markFailed: vi.fn(async () => undefined),
    removeTokens: vi.fn(async (tokens: string[]) => tokens.length),
    dueReceipts: vi.fn(async () => [{ id: 'p1', tickets: [{ id: 't1', token: TOKEN_A }, { id: 't2', token: TOKEN_B }] }]),
    markReceiptsChecked: vi.fn(async () => undefined),
    purgeOld: vi.fn(async () => 0),
  } as unknown as MobilePushRepository
  const client: ExpoPushClient = {
    send: vi.fn(async (messages: ExpoPushMessage[]) => {
      if (options.sendError) throw options.sendError
      return options.tickets ? options.tickets(messages) : messages.map((_, index) => ({ status: 'ok' as const, id: `t${index + 1}` }))
    }),
    receipts: vi.fn(async () => ({ t1: { status: 'ok' as const }, t2: { status: 'error' as const, details: { error: 'DeviceNotRegistered' } } })),
  }
  const worker = createMobilePushWorker({
    repository,
    client,
    activityDetails: vi.fn(async () => (options.details === undefined ? comment : options.details)),
    enabled: () => options.enabled ?? true,
  })
  return { worker, repository, client }
}

describe('mobile push worker', () => {
  it('stays off until the server switch is on', async () => {
    const { worker, repository } = setup({ enabled: false })
    expect(await worker.runSweep()).toMatchObject({ disabled: 'switch', sent: 0 })
    expect(repository.enqueueActivity).not.toHaveBeenCalled()
  })

  it('pushes the other member’s name only, to every signed-in phone, and opens the post', async () => {
    const { worker, repository, client } = setup()
    expect(await worker.runSweep()).toMatchObject({ queued: 2, claimed: 1, sent: 1, disabled: null })
    const sent = vi.mocked(client.send).mock.calls[0]![0]
    expect(sent).toEqual([TOKEN_A, TOKEN_B].map((to) => ({
      to, body: 'Arjun Mehta commented on your post', sound: 'default', priority: 'high', channelId: 'activity',
      data: { target: { kind: 'post', postId: 'post-1', commentId: 'c-1' }, notificationId: 'n1' },
    })))
    expect(repository.markSent).toHaveBeenCalledWith('p1', [{ id: 't1', token: TOKEN_A }, { id: 't2', token: TOKEN_B }])
  })

  it('pushes a message with the sender’s name and never its text, and skips it once read', async () => {
    const message = delivery({ kind: 'messages', notificationId: null, payload: { conversationId: 'conv-1', messageId: 'm-1' } })
    const { worker, client, repository } = setup({ deliveries: [message] })
    await worker.runSweep()
    expect(vi.mocked(client.send).mock.calls[0]![0][0]).toMatchObject({
      body: 'Rahul Sharma sent you a message', channelId: 'messages', data: { target: { kind: 'conversation', conversationId: 'conv-1' } },
    })
    vi.mocked(repository.messageDetails).mockResolvedValueOnce({ senderName: 'Rahul Sharma', senderActive: true, blocked: false, muted: false, unread: false })
    vi.mocked(client.send).mockClear()
    await worker.runSweep()
    expect(client.send).not.toHaveBeenCalled()
    expect(repository.markSkipped).toHaveBeenCalledWith('p1', 'already_read')
  })

  it('lets a chat\'s newest message push replace the older one on the phone; activity pushes never replace', async () => {
    const message = delivery({ kind: 'messages', notificationId: null, payload: { conversationId: 'conv-1', messageId: 'm-2' } })
    const { worker, client } = setup({ deliveries: [message] })
    await worker.runSweep()
    const sent = vi.mocked(client.send).mock.calls[0]![0]
    expect(sent.map((push) => [push.collapseId, push.tag])).toEqual([['conversation:conv-1', 'conversation:conv-1'], ['conversation:conv-1', 'conversation:conv-1']])
    expect(JSON.stringify(sent)).not.toContain('placeholder message text')

    const activity = setup()
    await activity.worker.runSweep()
    for (const push of vi.mocked(activity.client.send).mock.calls[0]![0]) {
      expect(push).not.toHaveProperty('collapseId')
      expect(push).not.toHaveProperty('tag')
    }
  })

  it('allows 100 message pushes an hour and keeps the other kinds at 10', async () => {
    expect(MESSAGE_PUSHES_PER_HOUR).toBe(100)
    expect(PUSHES_PER_HOUR).toBe(10)
    const message = (sentLastHour: number) => delivery({ kind: 'messages', notificationId: null, payload: { conversationId: 'conv-1', messageId: 'm-1' }, sentLastHour })
    const under = setup({ deliveries: [message(99)] })
    expect(await under.worker.runSweep()).toMatchObject({ sent: 1, skipped: 0 })
    const capped = setup({ deliveries: [message(100)] })
    expect(await capped.worker.runSweep()).toMatchObject({ sent: 0, skipped: 1 })
    expect(capped.repository.markSkipped).toHaveBeenCalledWith('p1', 'hourly_cap')
    const activity = setup({ deliveries: [delivery({ sentLastHour: 10 })] })
    expect(await activity.worker.runSweep()).toMatchObject({ sent: 0, skipped: 1 })
  })

  it('logs why each push was skipped (reason codes only) and the seconds from message to send', async () => {
    const sentAt = new Date('2026-12-26T09:41:17Z')
    const message = (id: string, overrides: Partial<PushDelivery> = {}) => delivery({
      id, kind: 'messages', notificationId: null, payload: { conversationId: 'conv-1', messageId: `m-${id}` }, ...overrides,
    })
    const { worker, repository, client } = setup({
      deliveries: [
        message('a', { sourceCreatedAt: new Date(sentAt.getTime() - 7_400) }),
        message('b'),
        message('c', { stale: true }),
        message('d'),
      ],
      tickets: (messages) => messages.map((_, index) => ({ status: 'ok' as const, id: `t${index + 1}` })),
    })
    vi.mocked(repository.messageDetails)
      .mockResolvedValueOnce({ senderName: 'Rahul Sharma', senderActive: true, blocked: false, muted: false, unread: true })
      .mockResolvedValueOnce({ senderName: 'Rahul Sharma', senderActive: true, blocked: false, muted: false, unread: false })
      .mockResolvedValueOnce({ senderName: 'Rahul Sharma', senderActive: true, blocked: false, muted: true, unread: true })
    const timed = createMobilePushWorker({ repository, client, activityDetails: vi.fn(async () => comment), enabled: () => true, now: () => sentAt })
    const result = await timed.runSweep()
    expect(result).toMatchObject({ claimed: 4, sent: 1, skipped: 3, sendDelaySeconds: [7], skippedReasons: { already_read: 1, stale: 1, muted: 1 } })
    const line = mobilePushLogLine('[mobile_push_sweep]', result)
    expect(line).not.toMatch(/Rahul|ExponentPushToken|conv-1|m-a/)
    void worker

    const quiet = setup()
    const plain = await quiet.worker.runSweep()
    expect(plain).not.toHaveProperty('skippedReasons')
    expect(plain).not.toHaveProperty('sendDelaySeconds')
  })

  it('keeps only a plain code from a skip reason', () => {
    expect(skipReasonCode('expo_rejected DeviceNotRegistered: "ExponentPushToken[x]" is not registered')).toBe('expo_rejected')
    expect(skipReasonCode('no_device')).toBe('no_device')
    expect(skipReasonCode('Rahul <a@b.co>')).toBe('other')
    expect(skipReasonCode(undefined)).toBe('other')
  })

  it('re-checks at the last moment, as the activity emails do', async () => {
    const cases: [Partial<PushDelivery>, ActivityDetails | null, string][] = [
      [{ recipientActive: false }, comment, 'recipient_inactive'],
      [{ kindEnabled: false }, comment, 'push_kind_off'],
      [{ stale: true }, comment, 'stale'],
      [{ sentLastHour: 10 }, comment, 'hourly_cap'],
      [{}, null, 'notification_gone'],
      [{}, { ...comment, read: true }, 'already_read'],
      [{}, { ...comment, blocked: true }, 'blocked'],
      [{}, { ...comment, actorActive: false }, 'actor_unavailable'],
      [{}, { ...comment, contentAvailable: false }, 'content_unavailable'],
    ]
    for (const [overrides, details, reason] of cases) {
      const { worker, repository, client } = setup({ deliveries: [delivery(overrides)], details })
      await worker.runSweep()
      expect(repository.markSkipped).toHaveBeenCalledWith('p1', reason)
      expect(client.send).not.toHaveBeenCalled()
    }
  })

  it('removes tokens of uninstalled apps, and retries when Expo is busy', async () => {
    const gone = setup({ tickets: (messages) => messages.map((_, index) => index === 0 ? { status: 'ok' as const, id: 't1' } : { status: 'error' as const, details: { error: 'DeviceNotRegistered' } }) })
    await gone.worker.runSweep()
    expect(gone.repository.removeTokens).toHaveBeenCalledWith([TOKEN_B])
    expect(gone.repository.markSent).toHaveBeenCalledWith('p1', [{ id: 't1', token: TOKEN_A }])

    const busy = setup({ deliveries: [delivery(), delivery({ id: 'p2' })], sendError: new ExpoPushError('expo_http_429', true) })
    expect(await busy.worker.runSweep()).toMatchObject({ retrying: 1 })
    expect(busy.repository.markFailed).toHaveBeenCalledWith('p1', 'expo_http_429', true)
    expect(busy.client.send).toHaveBeenCalledTimes(1)
  })

  it('reports Expo’s reason for a refused send in the sweep result, and stops the sweep on a refused token', async () => {
    const refused = setup({
      deliveries: [delivery(), delivery({ id: 'p2' })],
      sendError: new ExpoPushError('expo_http_401 UNAUTHORIZED: The bearer token is not authorized', true),
    })
    const result = await refused.worker.runSweep()
    expect(result).toMatchObject({ retrying: 1, error: 'expo_http_401 UNAUTHORIZED: The bearer token is not authorized' })
    expect(refused.client.send).toHaveBeenCalledTimes(1)
    expect(refused.repository.markFailed).toHaveBeenCalledWith('p1', 'expo_http_401 UNAUTHORIZED: The bearer token is not authorized', true)

    const rejected = setup({ tickets: (messages) => messages.map(() => ({ status: 'error' as const, message: 'x', details: { error: 'InvalidCredentials' } })) })
    expect(await rejected.worker.runSweep()).toMatchObject({ skipped: 1, error: 'expo_rejected InvalidCredentials' })
    expect(rejected.repository.markSkipped).toHaveBeenCalledWith('p1', 'expo_rejected InvalidCredentials')

    const fine = setup()
    expect(await fine.worker.runSweep()).not.toHaveProperty('error')
  })

  it('counts receipt errors by Expo’s code', async () => {
    const { worker, client } = setup()
    vi.mocked(client.receipts).mockResolvedValueOnce({ t1: { status: 'error', details: { error: 'InvalidCredentials' } }, t2: { status: 'error', details: { error: 'DeviceNotRegistered' } } })
    expect(await worker.runReceiptSweep()).toMatchObject({ removed: 1, errors: { InvalidCredentials: 1 } })
  })

  it('reads receipts and removes the tokens Expo can no longer reach', async () => {
    const { worker, repository } = setup()
    expect(await worker.runReceiptSweep()).toMatchObject({ checked: 1, removed: 1, disabled: null })
    expect(repository.removeTokens).toHaveBeenCalledWith([TOKEN_B])
    expect(repository.markReceiptsChecked).toHaveBeenCalledWith(['p1'])
  })
})

describe('mobile push log lines (worker diagnostic)', () => {
  // awslogs stores each printed line as its own event: every push line must be one complete line, and the diagnostic
  // (scripts/aws/mobile-push-worker-lines.jq, run by aws-mobile-push-worker-diagnostic.yml) must count it.
  const count = (messages: string[]) => Object.fromEntries(
    execFileSync('jq', ['-r', '-f', 'scripts/aws/mobile-push-worker-lines.jq'], {
      input: JSON.stringify({ events: messages.map((message, index) => ({ timestamp: 1_767_000_000_000 + index, message: `${message}\n` })) }),
      encoding: 'utf8',
    }).trim().split('\n').map((line) => line.split('=') as [string, string]),
  )

  it('logs a refused send and a receipt error each as one complete line that the diagnostic counts as an error', async () => {
    const refused = setup({ sendError: new ExpoPushError('expo_http_401 UNAUTHORIZED: The bearer token is not authorized', true) })
    const sweepLine = mobilePushLogLine('[mobile_push_sweep]', await refused.worker.runSweep())
    const receipts = setup()
    vi.mocked(receipts.client.receipts).mockResolvedValueOnce({ t1: { status: 'error', details: { error: 'InvalidCredentials' } }, t2: { status: 'ok' } })
    const receiptLine = mobilePushLogLine('[mobile_push_receipts]', await receipts.worker.runReceiptSweep())

    for (const line of [sweepLine, receiptLine]) expect(line).not.toMatch(/[\r\n]/)
    expect(sweepLine).toMatch(/^\[mobile_push_sweep\] \{.*"error":"expo_http_401 UNAUTHORIZED: The bearer token is not authorized".*\}$/)
    expect(receiptLine).toMatch(/^\[mobile_push_receipts\] \{.*"errors":\{"InvalidCredentials":1\}.*\}$/)
    expect(count([sweepLine, receiptLine])).toEqual({
      PUSH_LINES: '2', PUSH_ENABLED_LINES: '0', PUSH_REFUSED_SEND_LINES: '1', PUSH_RECEIPT_ERROR_LINES: '1', PUSH_ERROR_LINES: '2',
    })
  })

  it('counts the enabled line, error lines (even with a line break in the message) and leaves quiet sweeps alone', async () => {
    const quiet = setup()
    const lines = [
      mobilePushLogLine('[mobile_push_sweep]', { enabled: true }),
      mobilePushLogLine('[mobile_push_sweep]', await quiet.worker.runSweep()),
      mobilePushLogLine('[mobile_push_receipts]', await quiet.worker.runReceiptSweep()),
      mobilePushLogLine('[mobile_push_sweep_error]', 'AccessDeniedException: not authorized\nsecond line'),
      mobilePushLogLine('[mobile_push_receipts_error]', 'expo_unreachable'),
      'GET /api/health 200',
    ]
    for (const line of lines) expect(line).not.toMatch(/[\r\n]/)
    expect(count(lines)).toEqual({
      PUSH_LINES: '5', PUSH_ENABLED_LINES: '1', PUSH_REFUSED_SEND_LINES: '0', PUSH_RECEIPT_ERROR_LINES: '0', PUSH_ERROR_LINES: '2',
    })
  })
})

describe('push wording', () => {
  it('names the other member and what happened, nothing more', () => {
    expect(pushBody('connection_request', 'Priya Nair')).toBe('Priya Nair wants to connect')
    expect(pushBody('photo_tag', 'Sara Khan')).toBe('Sara Khan tagged you in a photo')
    expect(pushBody('message', null)).toBe('Someone sent you a message')
    expect(pushBody('unknown', 'X')).toBeNull()
  })
})
