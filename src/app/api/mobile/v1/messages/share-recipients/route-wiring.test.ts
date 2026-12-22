import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Batch 1: repost (POST /posts), send a post (POST /messages) and the share recipients (GET), wired to their code. */
const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  repost: vi.fn(async () => Response.json({ post: {} }, { status: 201 })),
  sendPost: vi.fn(async () => Response.json({ conversationId: 'c' }, { status: 201 })),
  recipients: vi.fn(async () => Response.json({ recipients: [], totalConnections: 0 })),
  create: vi.fn(async () => Response.json({ post: {} }, { status: 201 })),
  send: vi.fn(async () => Response.json({ message: {} })),
  inbox: vi.fn(async () => Response.json({ conversations: [] })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-share', () => ({ mobileShare: { repost: mocks.repost, sendPost: mocks.sendPost, recipients: mocks.recipients } }))
vi.mock('@/features/mobile-api/production-create-post', () => ({ mobileCreatePost: { create: mocks.create } }))
// With the post menu merged, a post body without { action: 'repost' } reaches publishing through mobilePostMenu.posts.
vi.mock('@/features/mobile-api/production-post-menu', () => ({ mobilePostMenu: { posts: mocks.create } }))
vi.mock('@/features/mobile-api/production-messages', () => ({ mobileMessages: { send: mocks.send, inbox: mocks.inbox } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, context: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>

async function routes() {
  return {
    posts: await import('../../posts/route') as unknown as Module,
    messages: await import('../route') as unknown as Module,
    recipients: await import('./route') as unknown as Module,
  }
}

const post = (path: string, body: unknown) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const methods = (module: Module) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key)).sort()

describe('mobile repost and send routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const { posts, messages, recipients } = await routes()
    expect(methods(posts)).toEqual(['POST'])
    expect(methods(messages)).toEqual(['GET', 'POST'])
    expect(methods(recipients)).toEqual(['GET'])
  })

  it('refuse a request without a signed-in member (401) before reading or sending anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const { posts, messages, recipients } = await routes()
    expect((await posts.POST!(post('posts', { action: 'repost', postId: 'p' }), undefined)).status).toBe(401)
    expect((await messages.POST!(post('messages', { action: 'send_post', postId: 'p', recipientId: 'r' }), undefined)).status).toBe(401)
    expect((await recipients.GET!(new Request('https://seanshore.example/api/mobile/v1/messages/share-recipients'), undefined)).status).toBe(401)
    for (const fn of [mocks.repost, mocks.sendPost, mocks.recipients, mocks.create, mocks.send]) expect(fn).not.toHaveBeenCalled()
  })

  it('send { action: repost } to the repost code and every other post body to publishing, unchanged', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const { posts } = await routes()
    const repost = post('posts', { action: 'repost', postId: 'p', body: 'Thoughts' })
    expect((await posts.POST!(repost, undefined)).status).toBe(201)
    expect(mocks.repost).toHaveBeenCalledWith(USER, repost)
    expect(await (mocks.repost.mock.calls[0] as unknown as [unknown, Request])[1].json()).toEqual({ action: 'repost', postId: 'p', body: 'Thoughts' })
    expect(mocks.create).not.toHaveBeenCalled()

    for (const body of [{ category: 'technical_discussion', body: 'Fair winds' }, { action: 'edit', postId: 'p' }]) {
      const create = post('posts', body)
      await posts.POST!(create, undefined)
      expect(mocks.create).toHaveBeenLastCalledWith(USER, create)
    }
    expect(mocks.repost).toHaveBeenCalledTimes(1)
  })

  it('send { action: send_post } to the share code and every other message body to sending, unchanged', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const { messages } = await routes()
    const share = post('messages', { action: 'send_post', postId: 'p', recipientId: 'r' })
    expect((await messages.POST!(share, undefined)).status).toBe(201)
    expect(mocks.sendPost).toHaveBeenCalledWith(USER, share)
    expect(mocks.send).not.toHaveBeenCalled()

    const message = post('messages', { conversationId: 'c', clientMessageId: 'm', body: 'Hi' })
    expect((await messages.POST!(message, undefined)).status).toBe(200)
    expect(mocks.send).toHaveBeenCalledWith(USER, message)
    expect(await (mocks.send.mock.calls[0] as unknown as [unknown, Request])[1].json()).toEqual({ conversationId: 'c', clientMessageId: 'm', body: 'Hi' })
    expect(mocks.sendPost).toHaveBeenCalledTimes(1)
  })

  it('pass the member and the request to the share recipients code', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const { recipients } = await routes()
    const request = new Request('https://seanshore.example/api/mobile/v1/messages/share-recipients?q=pla', { headers: { authorization: 'Bearer t' } })
    expect((await recipients.GET!(request, undefined)).status).toBe(200)
    expect(mocks.recipients).toHaveBeenCalledWith(USER, request)
  })
})
