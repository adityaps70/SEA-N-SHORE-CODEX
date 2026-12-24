import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  react: vi.fn(async () => Response.json({ message: {} })),
  deleteMessage: vi.fn(async () => Response.json({ messageId: 'm', conversationId: 'c' })),
  edit: vi.fn(async () => Response.json({ message: {} })),
  send: vi.fn(async () => Response.json({ message: {} })),
  sendPost: vi.fn(async () => Response.json({ conversationId: 'c' }, { status: 201 })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-messages', () => ({
  mobileMessages: { react: mocks.react, deleteMessage: mocks.deleteMessage, edit: mocks.edit, send: mocks.send, inbox: vi.fn() },
}))
vi.mock('@/features/mobile-api/production-share', () => ({ mobileShare: { sendPost: mocks.sendPost } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const MESSAGE_ID = '00000000-0000-4000-8000-0000000000a1'
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>

const request = (path: string, method: string, body?: unknown) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const params = { params: Promise.resolve({ messageId: MESSAGE_ID }) }

async function routes() {
  return {
    item: await import('./route') as unknown as Module,
    reaction: await import('./reaction/route') as unknown as Module,
    messages: await import('../../route') as unknown as Module,
  }
}

describe('mobile message action routes (batch 3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('offer only their methods', async () => {
    const { item, reaction } = await routes()
    expect(Object.keys(item).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['DELETE'])
    expect(Object.keys(reaction).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['POST'])
  })

  it('pass the member, the path id and the request through', async () => {
    const { item, reaction } = await routes()
    await item.DELETE!(request(`messages/items/${MESSAGE_ID}`, 'DELETE'), params)
    expect(mocks.deleteMessage).toHaveBeenCalledWith(USER, MESSAGE_ID)
    const react = request(`messages/items/${MESSAGE_ID}/reaction`, 'POST', { emoji: '👍' })
    await reaction.POST!(react, params)
    expect(mocks.react).toHaveBeenCalledWith(USER, MESSAGE_ID, react)
  })

  it('send { action: edit } to the edit code and every other message body to sending, unchanged', async () => {
    const { messages } = await routes()
    const edit = request('messages', 'POST', { action: 'edit', messageId: MESSAGE_ID, body: 'Edited' })
    await messages.POST!(edit, undefined)
    expect(mocks.edit).toHaveBeenCalledWith(USER, edit)
    const send = request('messages', 'POST', { conversationId: MESSAGE_ID, clientMessageId: MESSAGE_ID, body: 'Hi' })
    await messages.POST!(send, undefined)
    expect(mocks.send).toHaveBeenCalledWith(USER, send)
    expect(mocks.sendPost).not.toHaveBeenCalled()
  })

  it('refuse a request without a signed-in member (401) before touching any message', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const { item, reaction, messages } = await routes()
    expect((await item.DELETE!(request(`messages/items/${MESSAGE_ID}`, 'DELETE'), params)).status).toBe(401)
    expect((await reaction.POST!(request(`messages/items/${MESSAGE_ID}/reaction`, 'POST', { emoji: '👍' }), params)).status).toBe(401)
    expect((await messages.POST!(request('messages', 'POST', { action: 'edit', messageId: MESSAGE_ID, body: 'x' }), undefined)).status).toBe(401)
    for (const fn of [mocks.deleteMessage, mocks.react, mocks.edit]) expect(fn).not.toHaveBeenCalled()
  })
})
