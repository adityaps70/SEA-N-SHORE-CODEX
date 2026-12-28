import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { FeedComment, FeedCursor, FeedPost, HiddenPost, RecentlyDeletedPost } from '@/features/feed/types'
import { createMobileActivities, decodeActivityNext, encodeActivityNext, type MobileActivitiesDependencies } from './activities'
import { encodeNext } from './feed'

const USER: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'member@example.org' }
const OTHER = '00000000-0000-4000-8000-000000000002'
const POST_A = '00000000-0000-4000-8000-0000000000a1'
const POST_B = '00000000-0000-4000-8000-0000000000a2'
const CURSOR: FeedCursor = { createdAt: '2026-12-10T08:00:00.000Z', id: POST_A }
const ORGANIZATION = { id: '00000000-0000-4000-8000-0000000000c1', slug: 'placeholder-lines', name: 'Placeholder Lines', logoUrl: 'https://cdn.example/logo.webp' }
const me = { id: USER.id, slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, headline: 'Second Officer', rank: null, currentCompany: null }

function post(id: string, overrides: Partial<FeedPost> = {}): FeedPost {
  return {
    id, category: 'general' as FeedPost['category'], body: `Post ${id}`, postType: 'standard', createdAt: '2026-12-10T08:00:00.000Z',
    updatedAt: '2026-12-10T08:00:00.000Z', author: me, media: null, poll: null, likeCount: 0, viewerLiked: false, commentCount: 1,
    viewerSaved: false, viewerOwns: true, comments: [], audience: 'anyone',
    ...overrides,
  }
}

function comment(id: string, body: string): FeedComment {
  return { id, body, createdAt: '2026-12-11T09:00:00.000Z', author: me }
}

function hidden(overrides: Partial<HiddenPost> = {}): HiddenPost {
  return {
    id: POST_B, body: 'Hidden text', isRepost: false, createdAt: '2026-12-09T08:00:00.000Z', hiddenAt: '2026-12-12T08:00:00.000Z',
    author: { id: OTHER, slug: 'placeholder.other', fullName: 'Placeholder Other', avatarUrl: 'https://cdn.example/other.webp' },
    organization: null, thumbnail: null,
    ...overrides,
  }
}

function setup(options: {
  posts?: { entries: Array<{ cursor: FeedCursor; item: FeedPost }>; nextCursor: FeedCursor | null }
  comments?: { entries: Array<{ cursor: FeedCursor; item: { post: FeedPost; viewerComments: FeedComment[] } }>; nextCursor: FeedCursor | null }
  hidden?: HiddenPost[]
  deleted?: RecentlyDeletedPost[]
  hasProfile?: boolean
  posters?: Map<string, string>
} = {}) {
  const queries = {
    getMyActivityPosts: vi.fn(async () => options.posts ?? { entries: [{ cursor: CURSOR, item: post(POST_A) }], nextCursor: CURSOR }),
    getMyCommentActivity: vi.fn(async () => options.comments ?? { entries: [], nextCursor: null }),
    getMyHiddenPosts: vi.fn(async () => options.hidden ?? []),
    getMyRecentlyDeletedPosts: vi.fn(async () => options.deleted ?? []),
  }
  const deps = {
    feedQueriesFor: vi.fn(() => queries),
    videos: { videoUrl: vi.fn(() => null), posterUrls: vi.fn(async () => options.posters ?? new Map<string, string>()) },
    hasProfile: vi.fn(async () => options.hasProfile ?? true),
  } satisfies MobileActivitiesDependencies
  return { deps, queries, activities: createMobileActivities(deps) }
}

const get = (query: string) => new Request(`https://seanshore.example/api/mobile/v1/activities${query}`, { headers: { authorization: 'Bearer t' } })
const read = async (response: Response) => ({ status: response.status, body: await response.json() as Record<string, unknown> })

describe('GET /activities?tab=posts (D1)', () => {
  it('lists the bearer member’s own posts as the feed shows them, with an opaque next token', async () => {
    const { activities, deps, queries } = setup()
    const response = await activities.list(USER, get('?tab=posts'))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(deps.feedQueriesFor).toHaveBeenCalledWith(USER)
    expect(queries.getMyActivityPosts).toHaveBeenCalledWith(undefined)
    const body = await response.json() as { tab: string; posts: Array<{ id: string; audience: string; viewer: { owns: boolean } }>; next: string }
    expect(body.tab).toBe('posts')
    expect(body.posts.map((entry) => [entry.id, entry.audience, entry.viewer.owns])).toEqual([[POST_A, 'anyone', true]])
    expect(decodeActivityNext(body.next)).toEqual({ list: 'activity_posts', cursor: CURSOR })
    expect(body.next).not.toContain(POST_A)
  })

  it('is the default tab, and answers next: null on the last page', async () => {
    const { activities } = setup({ posts: { entries: [], nextCursor: null } })
    expect((await read(await activities.list(USER, get('')))).body).toEqual({ tab: 'posts', posts: [], next: null })
  })

  it('reads the following page from the token', async () => {
    const { activities, queries } = setup()
    await activities.list(USER, get(`?tab=posts&next=${encodeActivityNext({ list: 'activity_posts', cursor: CURSOR })}`))
    expect(queries.getMyActivityPosts).toHaveBeenCalledWith(CURSOR)
  })

  it('shows the organization, not the person, on an organization post the member may not manage (C4)', async () => {
    const managed = post(POST_A, { organization: ORGANIZATION, viewerOwns: false, viewerCanEdit: false, viewerCanDelete: false })
    const { activities } = setup({ posts: { entries: [{ cursor: CURSOR, item: managed }], nextCursor: null } })
    const body = (await read(await activities.list(USER, get('?tab=posts')))).body as { posts: Array<{ author: { fullName: string } }> }
    expect(body.posts[0]!.author.fullName).toBe('Placeholder Lines')
  })
})

describe('GET /activities?tab=comments (D1)', () => {
  it('lists each post with only the member’s own comments, and a token for the next page', async () => {
    const commented = post(POST_B, { author: { ...me, id: OTHER, slug: 'placeholder.other', fullName: 'Placeholder Other' }, viewerOwns: false })
    const { activities, queries } = setup({
      comments: { entries: [{ cursor: CURSOR, item: { post: commented, viewerComments: [comment('c1', 'Well said'), comment('c2', 'Agreed')] } }], nextCursor: CURSOR },
    })
    const { status, body } = await read(await activities.list(USER, get('?tab=comments')))
    expect(status).toBe(200)
    expect(queries.getMyCommentActivity).toHaveBeenCalledWith(undefined)
    const items = body.items as Array<{ post: { id: string }; comments: unknown[] }>
    expect(items[0]!.post.id).toBe(POST_B)
    expect(items[0]!.comments).toEqual([
      { id: 'c1', body: 'Well said', createdAt: '2026-12-11T09:00:00.000Z' },
      { id: 'c2', body: 'Agreed', createdAt: '2026-12-11T09:00:00.000Z' },
    ])
    expect(decodeActivityNext(body.next as string)).toEqual({ list: 'activity_comments', cursor: CURSOR })
    await activities.list(USER, get(`?tab=comments&next=${body.next as string}`))
    expect(queries.getMyCommentActivity).toHaveBeenLastCalledWith(CURSOR)
  })
})

describe('GET /activities?tab=hidden (D1)', () => {
  it('lists hidden posts with the person’s card, as the website shows them (the website’s query already leaves out blocked and suspended authors)', async () => {
    const { activities, queries } = setup({ hidden: [hidden()] })
    const { body } = await read(await activities.list(USER, get('?tab=hidden')))
    expect(queries.getMyHiddenPosts).toHaveBeenCalled()
    expect(body).toEqual({
      tab: 'hidden',
      posts: [{
        id: POST_B, body: 'Hidden text', isRepost: false, createdAt: '2026-12-09T08:00:00.000Z', hiddenAt: '2026-12-12T08:00:00.000Z',
        author: { id: OTHER, slug: 'placeholder.other', fullName: 'Placeholder Other', avatarUrl: 'https://cdn.example/other.webp', headline: null, rank: null, currentOrganization: null, foundingMember: false },
        organization: null, thumbnail: null,
      }],
      next: null,
    })
  })

  it('carries the organization as the author of a hidden organization post (C4)', async () => {
    const { activities } = setup({ hidden: [hidden({ organization: ORGANIZATION })] })
    const posts = (await read(await activities.list(USER, get('?tab=hidden')))).body.posts as Array<{ author: unknown; organization: unknown }>
    expect(posts[0]!.author).toEqual({
      id: 'placeholder-lines', slug: 'placeholder-lines', fullName: 'Placeholder Lines', avatarUrl: 'https://cdn.example/logo.webp', headline: null, rank: null, currentOrganization: null, foundingMember: false,
    })
    expect(posts[0]!.organization).toEqual({ slug: 'placeholder-lines', name: 'Placeholder Lines', logoUrl: 'https://cdn.example/logo.webp' })
    expect(JSON.stringify(posts)).not.toContain('Placeholder Other')
  })

  it('never sends the cookie-checked media route: a CDN photo as is, a video’s poster, otherwise no thumbnail', async () => {
    const videoPath = 'posts/p1/x/clip one.mp4'
    const posters = new Map([[videoPath, 'https://storage.example/poster.jpg?sig=1']])
    const { activities, deps } = setup({
      posters,
      hidden: [
        hidden({ id: 'h1', thumbnail: { url: 'https://cdn.example/m/i/photo.webp?sig=1', mimeType: 'image/webp' } }),
        hidden({ id: 'h2', thumbnail: { url: '/api/feed-media/posts/p1/x/clip%20one.mp4', mimeType: 'video/mp4' } }),
        hidden({ id: 'h3', thumbnail: { url: '/api/feed-media/posts/p1/x/other.webm', mimeType: 'video/webm' } }),
        hidden({ id: 'h4', thumbnail: { url: '/api/feed-media/posts/p1/x/photo.jpg', mimeType: 'image/jpeg' } }),
      ],
    })
    const posts = (await read(await activities.list(USER, get('?tab=hidden')))).body.posts as Array<{ id: string; thumbnail: unknown }>
    expect(deps.videos.posterUrls).toHaveBeenCalledTimes(1)
    expect(deps.videos.posterUrls).toHaveBeenCalledWith([videoPath, 'posts/p1/x/other.webm'])
    expect(posts.map((entry) => [entry.id, entry.thumbnail])).toEqual([
      ['h1', { url: 'https://cdn.example/m/i/photo.webp?sig=1', kind: 'image' }],
      ['h2', { url: 'https://storage.example/poster.jpg?sig=1', kind: 'video' }],
      ['h3', null],
      ['h4', null],
    ])
    expect(JSON.stringify(posts)).not.toContain('/api/feed-media/')
  })
})

describe('GET /activities?tab=deleted (D1)', () => {
  it('lists recently deleted posts with the website’s category label and the restore deadline', async () => {
    const { activities } = setup({
      deleted: [{ id: POST_A, category: 'career_advice', body: 'Gone', deletedAt: '2026-12-20T08:00:00.000Z', purgeAfter: '2027-01-19T08:00:00.000Z' }],
    })
    expect((await read(await activities.list(USER, get('?tab=deleted')))).body).toEqual({
      tab: 'deleted',
      posts: [{ id: POST_A, category: 'career_advice', categoryLabel: 'Career Advice', body: 'Gone', deletedAt: '2026-12-20T08:00:00.000Z', recoverableUntil: '2027-01-19T08:00:00.000Z' }],
      next: null,
    })
  })
})

describe('GET /activities errors', () => {
  it('refuses another tab with the list’s words, before reading', async () => {
    const { activities, deps } = setup()
    for (const tab of ['jobs', 'events', 'POSTS', '']) {
      expect((await read(await activities.list(USER, get(`?tab=${tab}`))))).toEqual({
        status: 400, body: { error: { code: 'invalid_request', message: 'Choose posts, comments, hidden or deleted.' } },
      })
    }
    expect(deps.feedQueriesFor).not.toHaveBeenCalled()
  })

  it('refuses a token from another list, the feed, a tab without pages, or garbage, with the website’s words', async () => {
    const { activities, queries } = setup()
    const invalid = { status: 400, body: { error: { code: 'invalid_request', message: 'The next page request was invalid.' } } }
    const commentsToken = encodeActivityNext({ list: 'activity_comments', cursor: CURSOR })
    expect(await read(await activities.list(USER, get(`?tab=posts&next=${commentsToken}`)))).toEqual(invalid)
    expect(await read(await activities.list(USER, get(`?tab=posts&next=${encodeNext({ mode: 'recent', cursor: CURSOR })}`)))).toEqual(invalid)
    expect(await read(await activities.list(USER, get(`?tab=hidden&next=${commentsToken}`)))).toEqual(invalid)
    expect(await read(await activities.list(USER, get('?tab=comments&next=nonsense')))).toEqual(invalid)
    expect(await read(await activities.list(USER, get(`?tab=posts&next=${'a'.repeat(401)}`)))).toEqual(invalid)
    expect(queries.getMyActivityPosts).not.toHaveBeenCalled()
    expect(queries.getMyCommentActivity).not.toHaveBeenCalled()
  })

  it('answers onboarding_required for a member without a professional profile (the website sends them to onboarding), never 401', async () => {
    const { activities, deps } = setup({ hasProfile: false })
    const { status, body } = await read(await activities.list(USER, get('?tab=posts')))
    expect(status).toBe(403)
    expect((body.error as { code: string }).code).toBe('onboarding_required')
    expect(deps.hasProfile).toHaveBeenCalledWith(USER)
    expect(deps.feedQueriesFor).not.toHaveBeenCalled()
  })
})
