import { describe, expect, it, vi } from 'vitest'
import { createMobileSupport, type MobileSupportDependencies } from './support'

const viewer = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.com' }
const TICKET = '1a2b3c4d-1111-4111-8111-111111111111'

function setup(overrides: Partial<MobileSupportDependencies> = {}) {
  const deps: MobileSupportDependencies = {
    viewer: vi.fn(async () => ({ profileId: viewer.id, name: 'A. Member', email: 'member@example.com' })),
    list: vi.fn(async () => [{ id: TICKET, topic: 'learning' as const, status: 'answered' as const, createdAt: '2026-12-01T00:00:00.000Z', lastMessageAt: '2026-12-02T00:00:00.000Z', preview: 'My certificate…' }]),
    get: vi.fn(async () => ({
      id: TICKET, topic: 'learning' as const, status: 'answered' as const, senderName: 'A. Member', senderEmail: 'member@example.com', senderProfileId: viewer.id,
      createdAt: '2026-12-01T00:00:00.000Z', closedAt: null,
      messages: [
        { id: 'm1', authorRole: 'member' as const, authorName: null, body: 'My certificate is missing.', createdAt: '2026-12-01T00:00:00.000Z' },
        { id: 'm2', authorRole: 'admin' as const, authorName: null, body: 'Fixed now.', createdAt: '2026-12-02T00:00:00.000Z' },
      ],
    })),
    create: vi.fn(async () => ({ ok: true as const, ticketId: TICKET })),
    reply: vi.fn(async () => ({ ok: true as const })),
    ipHash: vi.fn(() => 'hash'),
    refresh: vi.fn(),
    ...overrides,
  }
  return { support: createMobileSupport(deps), deps }
}
const post = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/support', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('mobile Help: contact and my requests', () => {
  it('opens the form with the topics and the member’s name and address prefilled', async () => {
    const { support, deps } = setup()
    const body = await (await support.form(viewer)).json()
    expect(body.topics[0]).toEqual({ id: 'account', label: 'Account and sign-in (including a lost two-step verification device)' })
    expect([body.name, body.email]).toEqual(['A. Member', 'member@example.com'])
    expect(deps.viewer).toHaveBeenCalledWith(viewer.id, viewer.email)
  })

  it('lists the member’s own requests with their reference and labels', async () => {
    const { support, deps } = setup()
    expect(await (await support.list(viewer)).json()).toEqual({ requests: [{
      id: TICKET, reference: 'SNS-1A2B3C4D', topic: 'learning', topicLabel: 'Courses and certificates', status: 'answered', statusLabel: 'Answered',
      createdAt: '2026-12-01T00:00:00.000Z', lastMessageAt: '2026-12-02T00:00:00.000Z', preview: 'My certificate…',
    }] })
    expect(deps.list).toHaveBeenCalledWith(viewer.id)
  })

  it('shows one request: support replies are marked, with no staff name or sender details', async () => {
    const { support, deps } = setup()
    const { request } = await (await support.request(viewer, TICKET)).json()
    expect(request.canReply).toBe(true)
    expect(request.messages.map((message: { fromSupport: boolean }) => message.fromSupport)).toEqual([false, true])
    expect(JSON.stringify(request)).not.toMatch(/senderEmail|senderName|authorName/)
    expect(deps.get).toHaveBeenCalledWith(viewer.id, TICKET)
    expect((await setup({ get: vi.fn(async () => null) }).support.request(viewer, TICKET)).status).toBe(404)
    expect((await support.request(viewer, 'nope')).status).toBe(404)
  })

  it('sends a new request from the member, linked to their profile', async () => {
    const { support, deps } = setup()
    const response = await support.action(viewer, post({ action: 'create', topic: 'learning', message: 'My certificate is missing from the profile.' }))
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({
      requestId: TICKET, reference: 'SNS-1A2B3C4D',
      message: 'Thanks, your message has been sent (reference SNS-1A2B3C4D). We reply by email and you can follow it under Help › My requests.',
    })
    expect(deps.create).toHaveBeenCalledWith({ senderProfileId: viewer.id, senderName: 'A. Member', senderEmail: 'member@example.com', ipHash: 'hash', topic: 'learning', body: 'My certificate is missing from the profile.' })
    expect(deps.refresh).toHaveBeenCalledWith(TICKET)
  })

  it('checks a new request as the Contact form does', async () => {
    const { support, deps } = setup()
    const short = await support.action(viewer, post({ action: 'create', topic: 'learning', message: 'Help' }))
    expect(short.status).toBe(400)
    expect((await short.json()).error.message).toBe('Write a little more, at least 10 characters, so we can help.')
    expect((await support.action(viewer, post({ action: 'create', topic: 'nope', message: 'Long enough message here.' }))).status).toBe(400)
    const phoneOnly = setup({ viewer: vi.fn(async () => ({ profileId: viewer.id, name: 'A. Member', email: '' })) })
    expect((await phoneOnly.support.action(viewer, post({ action: 'create', topic: 'learning', message: 'Long enough message here.' }))).status).toBe(400)
    expect(deps.create).not.toHaveBeenCalled()
    const limited = await setup({ create: vi.fn(async () => ({ ok: false as const, reason: 'rate_limited' as const })) }).support.action(viewer, post({ action: 'create', topic: 'learning', message: 'Long enough message here.' }))
    expect(limited.status).toBe(429)
  })

  it('replies to the member’s own request, and says why not when it cannot', async () => {
    const { support, deps } = setup()
    expect(await (await support.action(viewer, post({ action: 'reply', requestId: TICKET, message: 'Thanks!' }))).json()).toEqual({ message: 'Your reply has been sent. We will answer by email and here.' })
    expect(deps.reply).toHaveBeenCalledWith(viewer.id, TICKET, 'Thanks!')
    const closed = await setup({ reply: vi.fn(async () => ({ ok: false as const, reason: 'closed' as const })) }).support.action(viewer, post({ action: 'reply', requestId: TICKET, message: 'Hi' }))
    expect(closed.status).toBe(409)
    expect((await closed.json()).error.message).toBe('This request is closed. Send a new message from the Contact page if you still need help.')
    expect((await support.action(viewer, post({ action: 'reply', requestId: TICKET, message: '  ' }))).status).toBe(400)
    const failed = await setup({ reply: vi.fn(async () => { throw new Error('db') }) }).support.action(viewer, post({ action: 'reply', requestId: TICKET, message: 'Hi' }))
    expect(failed.status).toBe(500)
  })
})
