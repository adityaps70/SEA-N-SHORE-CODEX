import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessagingMessageDto } from '../queries'

const VIEWER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
const CONVERSATION_ID = '33333333-3333-4333-8333-333333333333'
const INCOMING_ID = '66666666-6666-4666-8666-666666666666'
const REPORTED_ID = '77777777-7777-4777-8777-777777777777'
const MINE_ID = '88888888-8888-4888-8888-888888888888'

const moderation = vi.hoisted(() => ({ reportContent: vi.fn(async () => ({ ok: true as const })) }))

vi.mock('../actions', () => ({ markConversationReadAction: vi.fn(async () => ({ ok: true, advanced: false, unreadCount: 0 })) }))
vi.mock('../unread-client', () => ({ publishMessagingUnreadCount: vi.fn() }))
vi.mock('@/features/moderation/actions', () => ({ reportContent: moderation.reportContent }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

function message(id: string, senderProfileId: string, body: string, extra: Partial<MessagingMessageDto> = {}): MessagingMessageDto {
  return {
    id,
    conversationId: CONVERSATION_ID,
    senderProfileId,
    clientMessageId: crypto.randomUUID(),
    body,
    createdAt: '2026-12-13T10:00:00.000Z',
    editedAt: null,
    deletedAt: null,
    ...extra,
  }
}

async function renderThread(messages: MessagingMessageDto[]) {
  const { MessageThread } = await import('./message-thread')
  render(
    <MessageThread
      viewerId={VIEWER_ID}
      conversationId={CONVERSATION_ID}
      otherName="Placeholder Member"
      otherHeadline={null}
      otherAvatarUrl={null}
      messages={messages}
      nextCursor={null}
      peerReadCursor={null}
    />,
  )
}

afterEach(() => cleanup())

describe('MessageThread: reporting one message (Dec 2026, App Store 1.2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Element.prototype.scrollIntoView = vi.fn()
  })

  it('offers Report on the other member’s messages only, and hides a message once reported', async () => {
    await renderThread([
      message(INCOMING_ID, OTHER_ID, 'Placeholder incoming message'),
      message(MINE_ID, VIEWER_ID, 'Placeholder message of mine'),
    ])

    expect(screen.queryByRole('button', { name: 'Report your message' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: "Report Placeholder Member's message" }))

    const dialog = screen.getByRole('dialog', { name: 'Report message' })
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'threats_or_violence' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Submit report' }))

    await waitFor(() => expect(moderation.reportContent).toHaveBeenCalledWith({
      targetType: 'message',
      targetId: INCOMING_ID,
      reason: 'threats_or_violence',
      details: '',
    }))
    expect(await within(dialog).findByText('Report submitted for review. We’ve hidden this message from you.')).toBeInTheDocument()
    expect(screen.queryByText('Placeholder incoming message')).not.toBeInTheDocument()
    expect(screen.getByText('You reported this message.')).toBeInTheDocument()
  })

  it('keeps a message the viewer reported earlier behind "You reported this message", with Show', async () => {
    await renderThread([message(REPORTED_ID, OTHER_ID, 'Placeholder reported message', { reportedByViewer: true })])

    expect(screen.queryByText('Placeholder reported message')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByText('Placeholder reported message')).toBeInTheDocument()
  })
})
