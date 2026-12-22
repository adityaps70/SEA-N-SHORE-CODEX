import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  react: vi.fn(async () => Response.json({ reaction: 'like', reactions: 1 })),
  comments: vi.fn(async () => Response.json({ comments: [], nextCursor: null })),
  commentOnPost: vi.fn(async () => Response.json({}, { status: 201 })),
  comment: vi.fn(async () => Response.json({}, { status: 201 })),
  hashtagPosts: vi.fn(async () => Response.json({ posts: [], next: null, caughtUp: true })),
  create: vi.fn(async () => Response.json({}, { status: 201 })),
  // POST /posts publishes a new post or, with { action: 'edit' }, edits one (features/mobile-api/post-menu.ts).
  posts: vi.fn(async () => Response.json({}, { status: 201 })),
  uploads: vi.fn(async () => Response.json({ postId: 'p', uploads: [] })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-post-interactions', () => ({
  mobilePostInteractions: { react: mocks.react, comments: mocks.comments, commentOnPost: mocks.commentOnPost, comment: mocks.comment },
}))
vi.mock('@/features/mobile-api/production-create-post', () => ({ mobileCreatePost: { create: mocks.create, uploads: mocks.uploads } }))
vi.mock('@/features/mobile-api/production-post-menu', () => ({ mobilePostMenu: { posts: mocks.posts } }))
// POST /posts also takes reposts ({ action: 'repost' }); src/app/api/mobile/v1/messages/share-recipients/route-wiring.test.ts covers them.
vi.mock('@/features/mobile-api/production-share', () => ({ mobileShare: { repost: vi.fn(), sendPost: vi.fn(), recipients: vi.fn() } }))
vi.mock('@/features/mobile-api/production-feed', () => ({ mobileFeed: { hashtagPosts: mocks.hashtagPosts } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const POST_ID = '00000000-0000-4000-8000-0000000000a1'
type Route = (request: Request, params: unknown) => Promise<Response>

async function routes() {
  const paths = { reaction: './reaction/route', comments: './comments/route', comment: '../../comments/route', hashtag: '../../hashtags/[tag]/posts/route', create: '../route', uploads: '../uploads/route' }
  return {
    reaction: await import(paths.reaction) as Record<string, Route | undefined>,
    comments: await import(paths.comments) as Record<string, Route | undefined>,
    comment: await import(paths.comment) as Record<string, Route | undefined>,
    hashtag: await import(paths.hashtag) as Record<string, Route | undefined>,
    create: await import(paths.create) as Record<string, Route | undefined>,
    uploads: await import(paths.uploads) as Record<string, Route | undefined>,
  }
}

const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const params = <T extends object>(value: T) => ({ params: Promise.resolve(value) })

describe('mobile post interaction routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const { reaction, comments, comment, hashtag } = await routes()
    expect(Object.keys(reaction).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['POST'])
    expect(Object.keys(comments).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(['GET', 'POST'])
    expect(Object.keys(comment).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['POST'])
    expect(Object.keys(hashtag).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['GET'])
  })

  it('create a post and sign its photo uploads only for a signed-in member', async () => {
    const { create, uploads } = await routes()
    expect(Object.keys(create).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['POST'])
    expect(Object.keys(uploads).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['POST'])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await create.POST!(request('posts', 'POST'), undefined)).status).toBe(401)
    expect((await uploads.POST!(request('posts/uploads', 'POST'), undefined)).status).toBe(401)
    expect(mocks.posts).not.toHaveBeenCalled()
    expect(mocks.uploads).not.toHaveBeenCalled()

    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    expect((await create.POST!(request('posts', 'POST'), undefined)).status).toBe(201)
    expect(mocks.posts).toHaveBeenCalledWith(USER, expect.any(Request))
    expect((await uploads.POST!(request('posts/uploads', 'POST'), undefined)).status).toBe(200)
  })

  it('refuse a request without a signed-in member (401) before touching any post', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const { reaction, comments, comment } = await routes()
    for (const response of [
      await reaction.POST!(request(`posts/${POST_ID}/reaction`, 'POST'), params({ id: POST_ID })),
      await comments.GET!(request(`posts/${POST_ID}/comments`), params({ id: POST_ID })),
      await comments.POST!(request(`posts/${POST_ID}/comments`, 'POST'), params({ id: POST_ID })),
      await comment.POST!(request('comments', 'POST'), undefined),
    ]) expect(response.status).toBe(401)
    for (const fn of [mocks.react, mocks.comments, mocks.commentOnPost, mocks.comment]) expect(fn).not.toHaveBeenCalled()
  })

  it('pass the member, the path id and the request to the mobile post code', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const { reaction, comments, comment, hashtag } = await routes()
    const react = request(`posts/${POST_ID}/reaction`, 'POST')
    expect((await reaction.POST!(react, params({ id: POST_ID }))).status).toBe(200)
    expect(mocks.react).toHaveBeenCalledWith(USER, POST_ID, react)
    await comments.GET!(request(`posts/${POST_ID}/comments`), params({ id: POST_ID }))
    expect(mocks.comments).toHaveBeenCalledWith(USER, POST_ID, expect.any(Request))
    expect((await comments.POST!(request(`posts/${POST_ID}/comments`, 'POST'), params({ id: POST_ID }))).status).toBe(201)
    expect(mocks.commentOnPost).toHaveBeenCalledWith(USER, POST_ID, expect.any(Request))
    expect((await comment.POST!(request('comments', 'POST'), undefined)).status).toBe(201)
    expect(mocks.comment).toHaveBeenCalledWith(USER, expect.any(Request))
    await hashtag.GET!(request('hashtags/Ships/posts'), params({ tag: 'Ships' }))
    expect(mocks.hashtagPosts).toHaveBeenCalledWith(USER, 'Ships', expect.any(Request))
  })
})
