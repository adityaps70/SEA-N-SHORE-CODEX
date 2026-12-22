import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 1 (repost and send to a connection): the production wiring, through the real routes, for a member signed in
 * with a bearer token and no website cookie session. Every cookie-bound read the website's own actions use throws
 * here, as it would for an app request (the 22 Dec sign-out bug), so a route that touched one would fail.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => { throw new AwsAuthenticationRequiredError('no cookie session') }
  return {
    AwsAuthenticationRequiredError,
    noCookie: vi.fn(async () => noCookie()),
    verifyMobileRequest: vi.fn(),
    feedQueriesFor: vi.fn(),
    getPostById: vi.fn(),
    repostPostWithAurora: vi.fn(async () => '00000000-0000-4000-8000-0000000000b1'),
    getNetworkHubFor: vi.fn(),
    startDirectConversation: vi.fn(async () => '00000000-0000-4000-8000-0000000000c1'),
    sendMessage: vi.fn(async () => ({})),
    flag: vi.fn(async () => undefined),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
// The other actions on the same paths (creating a post, sending a message) have their own tests.
vi.mock('@/features/mobile-api/production-create-post', () => ({ mobileCreatePost: { create: vi.fn(async () => Response.json({ created: true }, { status: 201 })) } }))
vi.mock('@/features/mobile-api/production-post-menu', () => ({ mobilePostMenu: { posts: vi.fn(async () => Response.json({ created: true }, { status: 201 })) } }))
vi.mock('@/features/mobile-api/production-messages', () => ({ mobileMessages: { send: vi.fn(async () => Response.json({ sent: true })), inbox: vi.fn() } }))
vi.mock('@/features/feed/queries', () => ({ feedQueriesFor: mocks.feedQueriesFor, getPostById: mocks.noCookie }))
vi.mock('@/features/feed/service', () => ({ repostPostWithAurora: mocks.repostPostWithAurora }))
vi.mock('@/features/feed/automated-moderation-flag', () => ({ flagAutomatedModeration: mocks.flag }))
vi.mock('@/features/network/queries', () => ({ getNetworkHubFor: mocks.getNetworkHubFor, getNetworkHub: mocks.noCookie }))
vi.mock('@/features/messaging/service', () => ({
  createProductionMessagingService: () => ({ startDirectConversation: mocks.startDirectConversation, sendMessage: mocks.sendMessage }),
}))
vi.mock('@/features/mobile-api/video-urls', () => ({ mobileVideoUrls: { videoUrl: () => null, posterUrls: async () => new Map() } }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const ORIGINAL = '00000000-0000-4000-8000-0000000000a1'
const CONNECTION = '22222222-2222-4222-8222-222222222222'
const author = { id: CONNECTION, slug: 'placeholder.author', fullName: 'Placeholder Author', avatarPath: null, avatarUrl: null, headline: null, rank: null, currentCompany: null }
const post = (id: string) => ({
  id, category: 'technical_discussion', body: 'Fair winds', postType: 'standard', createdAt: '2026-12-18T08:00:00.000Z', updatedAt: '2026-12-18T08:00:00.000Z',
  author, media: null, poll: null, reactionCount: 0, viewerReaction: null, likeCount: 0, viewerLiked: false, commentCount: 0, viewerSaved: false, comments: [],
})
type Route = (request: Request, context: unknown) => Promise<Response>

const json = (path: string, body: unknown) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify(body),
})

describe('production repost and send (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://seanshore.example')
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.getPostById.mockImplementation(async (id: string) => post(id))
    mocks.feedQueriesFor.mockImplementation(() => ({ getPostById: mocks.getPostById }))
    mocks.getNetworkHubFor.mockResolvedValue({ totalCount: 1, profiles: [{ ...author, rank: 'Master', currentCompany: null }] })
  })

  it('POST /posts { action: repost } reposts for the member behind the bearer token', async () => {
    const { POST } = await import('@/app/api/mobile/v1/posts/route') as unknown as { POST: Route }
    const response = await POST(json('posts', { action: 'repost', postId: ORIGINAL, body: 'Worth a read' }), undefined)
    expect(response.status).toBe(201)
    expect(mocks.feedQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.repostPostWithAurora).toHaveBeenCalledWith(USER.id, ORIGINAL, { body: 'Worth a read', mentionProfileIds: [], organizationMentionIds: [] })
    expect(mocks.flag).toHaveBeenCalledWith('post', '00000000-0000-4000-8000-0000000000b1', expect.objectContaining({ decision: 'allow' }))
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST /posts without an action still publishes a post', async () => {
    const { POST } = await import('@/app/api/mobile/v1/posts/route') as unknown as { POST: Route }
    const response = await POST(json('posts', { category: 'technical_discussion', body: 'Fair winds' }), undefined)
    expect(await response.json()).toEqual({ created: true })
    expect(mocks.repostPostWithAurora).not.toHaveBeenCalled()
  })

  it('POST /messages { action: send_post } sends the post’s link as the member behind the bearer token', async () => {
    const { POST } = await import('@/app/api/mobile/v1/messages/route') as unknown as { POST: Route }
    const response = await POST(json('messages', { action: 'send_post', postId: ORIGINAL, recipientId: CONNECTION }), undefined)
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ conversationId: '00000000-0000-4000-8000-0000000000c1' })
    expect(mocks.startDirectConversation).toHaveBeenCalledWith(USER.id, CONNECTION)
    expect(mocks.sendMessage).toHaveBeenCalledWith(USER.id, expect.objectContaining({
      conversationId: '00000000-0000-4000-8000-0000000000c1',
      body: `Placeholder Author's post on Sea N Shore:\nhttps://seanshore.example/posts/${ORIGINAL}`,
    }))
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST /messages without an action still sends a message', async () => {
    const { POST } = await import('@/app/api/mobile/v1/messages/route') as unknown as { POST: Route }
    const response = await POST(json('messages', { conversationId: CONNECTION, clientMessageId: ORIGINAL, body: 'Hi' }), undefined)
    expect(await response.json()).toEqual({ sent: true })
    expect(mocks.startDirectConversation).not.toHaveBeenCalled()
  })

  it('GET /messages/share-recipients reads the bearer member’s connections', async () => {
    const { GET } = await import('@/app/api/mobile/v1/messages/share-recipients/route') as unknown as { GET: Route }
    const response = await GET(new Request('https://seanshore.example/api/mobile/v1/messages/share-recipients?q=pla', { headers: { authorization: 'Bearer t' } }), undefined)
    expect(response.status).toBe(200)
    expect(mocks.getNetworkHubFor).toHaveBeenCalledWith(USER, 'connections', 'pla')
    expect(await response.json()).toEqual({
      recipients: [{ id: CONNECTION, slug: 'placeholder.author', fullName: 'Placeholder Author', avatarUrl: null, detail: 'Master' }],
      totalConnections: 1,
    })
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
