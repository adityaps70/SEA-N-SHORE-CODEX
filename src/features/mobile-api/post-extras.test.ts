import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { FeedPost, PostingOrganization } from '@/features/feed/types'
import { createMobilePostExtras, type MobilePostExtrasDependencies } from './post-extras'

const USER: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const POST_ID = '00000000-0000-4000-8000-0000000000a1'
const AUTHOR = '00000000-0000-4000-8000-000000000002'

function post(overrides: Partial<FeedPost> = {}): FeedPost {
  return {
    id: POST_ID, category: 'general' as FeedPost['category'], body: 'Fair winds', postType: 'standard',
    createdAt: '2026-12-10T08:00:00.000Z', updatedAt: '2026-12-10T08:00:00.000Z',
    author: { id: AUTHOR, slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, headline: null, rank: null, currentCompany: null },
    media: null, poll: null, likeCount: 0, viewerLiked: false, commentCount: 0, viewerSaved: false, viewerOwns: false, comments: [],
    ...overrides,
  }
}

const ORGANIZATIONS: PostingOrganization[] = [
  { id: '00000000-0000-4000-8000-0000000000c1', slug: 'placeholder-lines', name: 'Placeholder Lines', logoUrl: 'https://cdn.example/logo.webp' },
  { id: '00000000-0000-4000-8000-0000000000c2', slug: 'placeholder-tankers', name: 'Placeholder Tankers', logoUrl: null },
]

function setup(options: { post?: FeedPost | null; organizations?: PostingOrganization[]; record?: () => Promise<boolean> } = {}) {
  const queries = {
    getPostById: vi.fn(async (id: string) => id === POST_ID ? (options.post === undefined ? post() : options.post) : null),
    getPostingOrganizations: vi.fn(async () => options.organizations ?? ORGANIZATIONS),
  }
  const deps = {
    feedQueriesFor: vi.fn(() => queries),
    recordFeedback: vi.fn(options.record ?? (async () => true)),
    countMetric: vi.fn(),
  } satisfies MobilePostExtrasDependencies
  return { deps, queries, extras: createMobilePostExtras(deps) }
}

const feedback = (body: unknown, raw = false) => new Request(`https://seanshore.example/api/mobile/v1/posts/${POST_ID}/feedback`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, body: raw ? String(body) : JSON.stringify(body),
})
const answer = async (response: Response) => ({ status: response.status, body: await response.json() as Record<string, unknown> })

describe('GET /posts/publishers (C1)', () => {
  it('lists the organizations the bearer member may post for, in the website’s order, with only the listed fields', async () => {
    const { extras, deps } = setup({ organizations: ORGANIZATIONS.map((organization) => ({ ...organization, extra: 'not sent' }) as PostingOrganization) })
    const response = await extras.publishers(USER)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(deps.feedQueriesFor).toHaveBeenCalledWith(USER)
    expect(await response.json()).toEqual({ organizations: ORGANIZATIONS })
  })

  it('answers an empty list for a member who manages no page', async () => {
    const { extras } = setup({ organizations: [] })
    expect(await answer(await extras.publishers(USER))).toEqual({ status: 200, body: { organizations: [] } })
  })
})

describe('POST /posts/:id/feedback (C3)', () => {
  it('records "Show less like this" for the bearer member and counts it, as the website’s action does', async () => {
    const { extras, deps, queries } = setup()
    expect(await answer(await extras.feedback(USER, POST_ID, feedback({ kind: 'show_less' })))).toEqual({ status: 200, body: { recorded: true } })
    expect(queries.getPostById).toHaveBeenCalledWith(POST_ID)
    expect(deps.recordFeedback).toHaveBeenCalledWith(USER.id, POST_ID, 'show_less')
    expect(deps.countMetric).toHaveBeenCalledWith('feed.show_less')
  })

  it('checks the post is visible to the member first: a blocked, hidden-profile or private post is 404 and records nothing', async () => {
    const { extras, deps } = setup({ post: null })
    expect(await answer(await extras.feedback(USER, POST_ID, feedback({ kind: 'show_less' })))).toEqual({
      status: 404, body: { error: { code: 'not_found', message: 'This post isn’t available.' } },
    })
    expect(deps.recordFeedback).not.toHaveBeenCalled()
    expect(deps.countMetric).not.toHaveBeenCalled()
  })

  it('refuses the member’s own post and one they may delete (the website never offers it there)', async () => {
    for (const own of [post({ viewerOwns: true }), post({ viewerCanDelete: true })]) {
      const { extras, deps } = setup({ post: own })
      const { status, body } = await answer(await extras.feedback(USER, POST_ID, feedback({ kind: 'show_less' })))
      expect(status).toBe(403)
      expect((body.error as { code: string }).code).toBe('not_permitted')
      expect(deps.recordFeedback).not.toHaveBeenCalled()
    }
  })

  it('answers "Invalid post." for a bad id, another kind, extra fields or a body that is not JSON, before reading', async () => {
    const { extras, deps, queries } = setup()
    const invalid = { status: 400, body: { error: { code: 'invalid_request', message: 'Invalid post.' } } }
    expect(await answer(await extras.feedback(USER, 'not-a-post', feedback({ kind: 'show_less' })))).toEqual(invalid)
    expect(await answer(await extras.feedback(USER, POST_ID, feedback({ kind: 'not_relevant' })))).toEqual(invalid)
    expect(await answer(await extras.feedback(USER, POST_ID, feedback({ kind: 'show_less', note: 'why' })))).toEqual(invalid)
    expect(await answer(await extras.feedback(USER, POST_ID, feedback({})))).toEqual(invalid)
    expect((await extras.feedback(USER, POST_ID, feedback('{nope', true))).status).toBe(400)
    expect(queries.getPostById).not.toHaveBeenCalled()
    expect(deps.recordFeedback).not.toHaveBeenCalled()
  })

  it('answers 503 with the website’s words when the feedback could not be saved, never 401', async () => {
    const unsaved = { status: 503, body: { error: { code: 'temporarily_unavailable', message: 'We could not save that. Please try again.' } } }
    const thrown = setup({ record: async () => { throw new Error('db down') } })
    expect(await answer(await thrown.extras.feedback(USER, POST_ID, feedback({ kind: 'show_less' })))).toEqual(unsaved)
    const gone = setup({ record: async () => false })
    expect(await answer(await gone.extras.feedback(USER, POST_ID, feedback({ kind: 'show_less' })))).toEqual(unsaved)
    expect(thrown.deps.countMetric).not.toHaveBeenCalled()
    expect(gone.deps.countMetric).not.toHaveBeenCalled()
  })
})
