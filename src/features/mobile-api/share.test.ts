import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { FeedPost } from '@/features/feed/types'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import { mobileBodyAction } from './http'
import { createMobileShare, MOBILE_REPOST_BODY_MAX_BYTES } from './share'

const member: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'member@example.org' }
const ORIGINAL = '00000000-0000-4000-8000-0000000000a1'
const REPOST = '00000000-0000-4000-8000-0000000000b1'
const CONNECTION = '00000000-0000-4000-8000-000000000002'
const CONVERSATION = '00000000-0000-4000-8000-0000000000c1'
const MESSAGE_ID = '00000000-0000-4000-8000-0000000000d1'
const author = { id: CONNECTION, slug: 'placeholder.author', fullName: 'Placeholder Author', avatarPath: null, avatarUrl: null, headline: 'Chief Engineer', rank: null, currentCompany: null }
const allow: AutomatedModerationAssessment = { decision: 'allow', category: null, reason: null, ruleIds: [] }
const block = { decision: 'block', category: 'abuse', reason: 'r', ruleIds: ['x'] } as unknown as AutomatedModerationAssessment

function feedPost(id: string): FeedPost {
  return {
    id, category: 'technical_discussion', body: id === REPOST ? 'My thoughts' : 'Fair winds', postType: 'standard', createdAt: '2026-12-18T08:00:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z', author, media: null, poll: null, reactionCount: 0, viewerReaction: null, likeCount: 0,
    viewerLiked: false, commentCount: 0, viewerSaved: false, comments: [],
  } as FeedPost
}

function setup(options: { assessment?: AutomatedModerationAssessment; visible?: boolean; repost?: () => Promise<string>; start?: () => Promise<string> } = {}) {
  const getPostById = vi.fn(async (id: string) => options.visible === false ? null : feedPost(id))
  const deps = {
    feedQueriesFor: vi.fn(() => ({ getPostById })),
    videos: { videoUrl: () => null, posterUrls: async () => new Map() } as never,
    repostPost: vi.fn(options.repost ?? (async () => REPOST)),
    assessText: vi.fn(() => options.assessment ?? allow),
    moderationBlockMessage: () => 'Website safety words.',
    flagForReview: vi.fn(async () => undefined),
    messageForErrorCode: (code: string) => `Website words for ${code}.`,
    networkHubFor: vi.fn(async () => ({
      totalCount: 23,
      profiles: Array.from({ length: 23 }, (_, index) => ({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, slug: `member-${index}`, fullName: `Member ${index}`,
        avatarUrl: index === 0 ? 'https://cdn.example/a.jpg' : null, rank: index === 0 ? 'Master' : null, currentCompany: index === 0 ? 'Placeholder Lines' : null,
        headline: index === 1 ? 'Cadet' : null,
      })),
    }) as never),
    messaging: {
      startDirectConversation: vi.fn(options.start ?? (async () => CONVERSATION)),
      sendMessage: vi.fn(async () => ({})),
    },
    postShareUrl: vi.fn(async (id: string) => `https://seanshore.example/posts/${id}`),
    newId: () => MESSAGE_ID,
  }
  return { deps, getPostById, api: createMobileShare(deps) }
}

const json = (path: string, body: unknown) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})
type Answer = { post?: { id: string; body: string }; conversationId?: string; recipients?: Array<Record<string, unknown>>; totalConnections?: number; error?: { code: string; message: string } }
const read = async (response: Response) => ({ status: response.status, body: await response.json() as Answer })

describe('the action named in a body (one exempt text path, more than one action)', () => {
  it('reads it from a copy, leaving the body for the handler', async () => {
    const request = json('posts', { action: 'repost', postId: ORIGINAL })
    expect(await mobileBodyAction(request)).toBe('repost')
    expect(await request.json()).toEqual({ action: 'repost', postId: ORIGINAL })
  })

  it('gives null for a body without one, or one it cannot read (the original handler answers)', async () => {
    expect(await mobileBodyAction(json('posts', { category: 'technical_discussion', body: 'x' }))).toBeNull()
    expect(await mobileBodyAction(json('posts', { action: 7 }))).toBeNull()
    expect(await mobileBodyAction(json('posts', ['repost']))).toBeNull()
    expect(await mobileBodyAction(new Request('https://seanshore.example/x', { method: 'POST', body: '{' , headers: { 'content-type': 'application/json' } }))).toBeNull()
    expect(await mobileBodyAction(new Request('https://seanshore.example/x', { method: 'POST', body: JSON.stringify({ action: 'repost' }) }))).toBeNull()
    expect(await mobileBodyAction(json('posts', { action: 'repost', body: 'x'.repeat(MOBILE_REPOST_BODY_MAX_BYTES) }), MOBILE_REPOST_BODY_MAX_BYTES)).toBeNull()
  })
})

describe('mobile repost', () => {
  it('reposts the original as the member and answers with the repost as the feed shows it', async () => {
    const { api, deps } = setup()
    const { status, body } = await read(await api.repost(member, json('posts', { action: 'repost', postId: ORIGINAL })))
    expect(status).toBe(201)
    expect(body.post?.id).toBe(REPOST)
    expect(deps.repostPost).toHaveBeenCalledWith(member.id, ORIGINAL)
    expect(deps.assessText).not.toHaveBeenCalled()
    expect(deps.flagForReview).not.toHaveBeenCalled()
    expect(deps.feedQueriesFor).toHaveBeenCalledWith(member)
  })

  it('reposts with the member’s thoughts, checked by the safety filter and queued for review as the website does', async () => {
    const { api, deps } = setup()
    const { status } = await read(await api.repost(member, json('posts', { action: 'repost', postId: ORIGINAL, body: '  My thoughts  ' })))
    expect(status).toBe(201)
    expect(deps.assessText).toHaveBeenCalledWith(['My thoughts'])
    expect(deps.repostPost).toHaveBeenCalledWith(member.id, ORIGINAL, { body: 'My thoughts', mentionProfileIds: [], organizationMentionIds: [] })
    expect(deps.flagForReview).toHaveBeenCalledWith('post', REPOST, allow)
  })

  it('treats blank thoughts as a plain repost', async () => {
    const { api, deps } = setup()
    await api.repost(member, json('posts', { action: 'repost', postId: ORIGINAL, body: '   ' }))
    expect(deps.repostPost).toHaveBeenCalledWith(member.id, ORIGINAL)
  })

  it('stores nothing the safety filter refuses', async () => {
    const { api, deps } = setup({ assessment: block })
    const { status, body } = await read(await api.repost(member, json('posts', { action: 'repost', postId: ORIGINAL, body: 'bad' })))
    expect(status).toBe(403)
    expect(body.error).toEqual({ code: 'content_blocked', message: 'Website safety words.' })
    expect(deps.repostPost).not.toHaveBeenCalled()
  })

  it('refuses thoughts over 3,000 characters with the website’s words', async () => {
    const { api, deps } = setup()
    const { status, body } = await read(await api.repost(member, json('posts', { action: 'repost', postId: ORIGINAL, body: 'x'.repeat(3001) })))
    expect(status).toBe(400)
    expect(body.error).toEqual({ code: 'invalid_request', message: 'Keep your thoughts to 3,000 characters or fewer.' })
    expect(deps.repostPost).not.toHaveBeenCalled()
  })

  it('answers not found for a post the member can’t see or a bad id, before reposting', async () => {
    for (const [visible, postId] of [[false, ORIGINAL], [true, 'not-a-uuid'], [true, 7]] as const) {
      const { api, deps } = setup({ visible })
      const { status, body } = await read(await api.repost(member, json('posts', { action: 'repost', postId })))
      expect(status).toBe(404)
      expect(body.error).toEqual({ code: 'not_found', message: 'This post is no longer available to repost.' })
      expect(deps.repostPost).not.toHaveBeenCalled()
    }
  })

  it('refuses unknown fields (the app sends exactly what the route takes)', async () => {
    const { api, deps } = setup()
    const { status } = await read(await api.repost(member, json('posts', { action: 'repost', postId: ORIGINAL, groupId: CONNECTION })))
    expect(status).toBe(400)
    expect(deps.repostPost).not.toHaveBeenCalled()
  })

  it('maps the service’s refusals to the website’s words', async () => {
    const cases: Array<[string, number, string, string]> = [
      ['feed_repost_duplicate', 409, 'conflict', 'You already reposted this post.'],
      ['feed_repost_source_unavailable', 404, 'not_found', 'This post is no longer available to repost.'],
      ['feed_interaction_unavailable', 404, 'not_found', 'This post is no longer available to repost.'],
      ['feed_post_rate_limited', 429, 'rate_limited', 'Website words for feed_post_rate_limited.'],
    ]
    for (const [code, status, errorCode, message] of cases) {
      const { api } = setup({ repost: async () => { throw new Error(code) } })
      const answer = await read(await api.repost(member, json('posts', { action: 'repost', postId: ORIGINAL })))
      expect(answer.status).toBe(status)
      expect(answer.body.error).toEqual({ code: errorCode, message })
    }
  })

  it('leaves any other failure to the server-error path', async () => {
    const { api } = setup({ repost: async () => { throw new Error('database down') } })
    await expect(api.repost(member, json('posts', { action: 'repost', postId: ORIGINAL }))).rejects.toThrow('database down')
  })
})

describe('mobile send a post to a connection', () => {
  it('opens the conversation and sends the website’s message: the note, then the post’s link', async () => {
    const { api, deps } = setup()
    const { status, body } = await read(await api.sendPost(member, json('messages', { action: 'send_post', postId: ORIGINAL, recipientId: CONNECTION, note: ' Have a look ' })))
    expect(status).toBe(201)
    expect(body).toEqual({ conversationId: CONVERSATION })
    expect(deps.messaging.startDirectConversation).toHaveBeenCalledWith(member.id, CONNECTION)
    expect(deps.messaging.sendMessage).toHaveBeenCalledWith(member.id, {
      conversationId: CONVERSATION,
      clientMessageId: MESSAGE_ID,
      body: `Have a look\n\nPlaceholder Author's post on Sea N Shore:\nhttps://seanshore.example/posts/${ORIGINAL}`,
    })
  })

  it('names the organization, not the person who posted for it, as the website now does', async () => {
    const { api, deps, getPostById } = setup()
    getPostById.mockResolvedValueOnce({ ...feedPost(ORIGINAL), organization: { id: 'org-1', slug: 'placeholder-shipping', name: 'Placeholder Shipping', logoUrl: null } })
    await api.sendPost(member, json('messages', { action: 'send_post', postId: ORIGINAL, recipientId: CONNECTION }))
    expect(deps.messaging.sendMessage).toHaveBeenCalledWith(member.id, expect.objectContaining({ body: `Placeholder Shipping's post on Sea N Shore:\nhttps://seanshore.example/posts/${ORIGINAL}` }))
  })

  it('sends just the link without a note', async () => {
    const { api, deps } = setup()
    await api.sendPost(member, json('messages', { action: 'send_post', postId: ORIGINAL, recipientId: CONNECTION }))
    expect(deps.messaging.sendMessage).toHaveBeenCalledWith(member.id, expect.objectContaining({ body: `Placeholder Author's post on Sea N Shore:\nhttps://seanshore.example/posts/${ORIGINAL}` }))
  })

  it('refuses the member themselves, a long note, and a missing recipient with the website’s words', async () => {
    const { api, deps } = setup()
    const cases: Array<[unknown, string]> = [
      [{ action: 'send_post', postId: ORIGINAL, recipientId: member.id }, 'Choose one of your connections. You cannot send a post to yourself.'],
      [{ action: 'send_post', postId: ORIGINAL, recipientId: CONNECTION, note: 'x'.repeat(1001) }, 'Keep your note to 1,000 characters or fewer.'],
      [{ action: 'send_post', postId: ORIGINAL }, 'Choose a connection to send this post to.'],
      [{ action: 'send_post', postId: ORIGINAL, recipientId: 'nope' }, 'Choose a connection to send this post to.'],
    ]
    for (const [input, message] of cases) {
      const { status, body } = await read(await api.sendPost(member, json('messages', input)))
      expect(status).toBe(400)
      expect(body.error).toEqual({ code: 'invalid_request', message })
    }
    expect(deps.messaging.startDirectConversation).not.toHaveBeenCalled()
  })

  it('answers not found for a post the member can’t see, sending nothing', async () => {
    const { api, deps } = setup({ visible: false })
    const { status, body } = await read(await api.sendPost(member, json('messages', { action: 'send_post', postId: ORIGINAL, recipientId: CONNECTION })))
    expect(status).toBe(404)
    expect(body.error).toEqual({ code: 'not_found', message: 'This post is no longer available to share.' })
    expect(deps.messaging.startDirectConversation).not.toHaveBeenCalled()
  })

  it('answers messaging’s refusal (not a connection the member may message) as not permitted', async () => {
    const { api, deps } = setup({ start: async () => { throw new Error('messaging_not_allowed') } })
    const { status, body } = await read(await api.sendPost(member, json('messages', { action: 'send_post', postId: ORIGINAL, recipientId: CONNECTION })))
    expect(status).toBe(403)
    expect(body.error?.code).toBe('not_permitted')
    expect(deps.messaging.sendMessage).not.toHaveBeenCalled()
  })
})

describe('mobile share recipients', () => {
  it('lists up to 20 matching connections, described as the website describes them', async () => {
    const { api, deps } = setup()
    const { status, body } = await read(await api.recipients(member, new Request('https://seanshore.example/api/mobile/v1/messages/share-recipients?q=%20mem%20')))
    expect(status).toBe(200)
    expect(deps.networkHubFor).toHaveBeenCalledWith(member, 'connections', 'mem')
    expect(body.totalConnections).toBe(23)
    expect(body.recipients).toHaveLength(20)
    expect(body.recipients?.[0]).toEqual({ id: '00000000-0000-4000-8000-000000000000', slug: 'member-0', fullName: 'Member 0', avatarUrl: 'https://cdn.example/a.jpg', detail: 'Master · Placeholder Lines' })
    expect(body.recipients?.[1]?.detail).toBe('Cadet')
    expect(body.recipients?.[2]?.detail).toBe('Maritime professional')
  })

  it('lists every connection without a search, and refuses a search over 80 characters', async () => {
    const { api, deps } = setup()
    await api.recipients(member, new Request('https://seanshore.example/api/mobile/v1/messages/share-recipients'))
    expect(deps.networkHubFor).toHaveBeenCalledWith(member, 'connections', '')
    const { status, body } = await read(await api.recipients(member, new Request(`https://seanshore.example/api/mobile/v1/messages/share-recipients?q=${'x'.repeat(81)}`)))
    expect(status).toBe(400)
    expect(body.error).toEqual({ code: 'invalid_request', message: 'Search with 80 characters or fewer.' })
  })
})
