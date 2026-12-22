import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { FeedPoll, FeedPost } from '@/features/feed/types'
import { toMobilePost } from './feed'
import { createMobilePollNewPosts } from './poll-new-posts'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const author = { id: '00000000-0000-4000-8000-000000000002', slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, headline: null, rank: null, currentCompany: null }
const POST_ID = '00000000-0000-4000-8000-0000000000a1'
const OPTION_A = '00000000-0000-4000-8000-0000000000b1'
const OPTION_B = '00000000-0000-4000-8000-0000000000b2'

function poll(votesA: number, votesB: number, viewerOptionId: string | null): FeedPoll {
  // Stored out of order: the app gets them by position, as the website shows them.
  return {
    options: [
      { id: OPTION_B, label: 'Starboard', position: 1, voteCount: votesB },
      { id: OPTION_A, label: 'Port', position: 0, voteCount: votesA },
    ],
    totalVotes: votesA + votesB,
    viewerOptionId,
  }
}

function post(overrides: Partial<FeedPost> = {}): FeedPost {
  return {
    id: POST_ID,
    category: 'general' as FeedPost['category'],
    body: 'Which side?',
    postType: 'poll',
    createdAt: '2026-12-10T08:00:00.000Z',
    updatedAt: '2026-12-10T08:00:00.000Z',
    author,
    media: null,
    poll: poll(1, 2, null),
    likeCount: 0,
    viewerLiked: false,
    commentCount: 0,
    viewerSaved: false,
    comments: [],
    ...overrides,
  }
}

function setup(options: { before?: FeedPost | null; after?: FeedPost | null; voteError?: Error; count?: number } = {}) {
  const before = options.before === undefined ? post() : options.before
  const after = options.after === undefined ? post({ poll: poll(2, 2, OPTION_A) }) : options.after
  const queries = { getPostById: vi.fn<(id: string) => Promise<FeedPost | null>>().mockResolvedValueOnce(before).mockResolvedValueOnce(after) }
  const deps = {
    feedQueriesFor: vi.fn(() => queries),
    setPollVote: vi.fn(async () => {
      if (options.voteError) throw options.voteError
      return true
    }),
    countNewPosts: vi.fn(async () => options.count ?? 3),
  }
  return { api: createMobilePollNewPosts(deps), deps, queries }
}

function voteRequest(body: unknown, contentType = 'application/json') {
  return new Request(`https://seanshore.example/api/mobile/v1/posts/${POST_ID}/vote`, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

const countRequest = (query: string) => new Request(`https://seanshore.example/api/mobile/v1/feed/new-count${query}`)

describe('POST /posts/:id/vote', () => {
  it('records the vote with the website service and answers with the refreshed poll', async () => {
    const { api, deps, queries } = setup()
    const response = await api.vote(viewer, POST_ID, voteRequest({ optionId: OPTION_A }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(deps.feedQueriesFor).toHaveBeenCalledWith(viewer)
    expect(deps.setPollVote).toHaveBeenCalledWith(viewer.id, POST_ID, OPTION_A)
    expect(queries.getPostById).toHaveBeenCalledTimes(2)
    const body = await response.json()
    expect(body).toEqual({
      poll: {
        options: [{ id: OPTION_A, label: 'Port', votes: 2 }, { id: OPTION_B, label: 'Starboard', votes: 2 }],
        totalVotes: 4,
        viewerOptionId: OPTION_A,
      },
    })
    // The same shape the feed sends for the post.
    expect(body.poll).toEqual(toMobilePost(post({ poll: poll(2, 2, OPTION_A) })).poll)
  })

  it('lets the member change their vote, as the website does', async () => {
    const { api, deps } = setup({ before: post({ poll: poll(2, 2, OPTION_A) }), after: post({ poll: poll(1, 3, OPTION_B) }) })
    const response = await api.vote(viewer, POST_ID, voteRequest({ optionId: OPTION_B }))
    expect(response.status).toBe(200)
    expect(deps.setPollVote).toHaveBeenCalledWith(viewer.id, POST_ID, OPTION_B)
    expect((await response.json()).poll.viewerOptionId).toBe(OPTION_B)
  })

  it('refuses a malformed post id or body before touching anything', async () => {
    const { api, deps } = setup()
    expect((await api.vote(viewer, 'not-a-uuid', voteRequest({ optionId: OPTION_A }))).status).toBe(404)
    for (const body of [{}, { optionId: 'x' }, { optionId: 7 }, [], null]) {
      const response = await api.vote(viewer, POST_ID, voteRequest(body))
      expect(response.status).toBe(400)
      expect((await response.json()).error).toEqual({ code: 'invalid_request', message: 'Invalid poll option.' })
    }
    expect((await api.vote(viewer, POST_ID, voteRequest('{', 'application/json'))).status).toBe(400)
    expect((await api.vote(viewer, POST_ID, voteRequest({ optionId: OPTION_A }, 'text/plain'))).status).toBe(415)
    expect(deps.feedQueriesFor).not.toHaveBeenCalled()
    expect(deps.setPollVote).not.toHaveBeenCalled()
  })

  it('answers 404 for a post the viewer cannot see, and never votes on it', async () => {
    const { api, deps } = setup({ before: null })
    const response = await api.vote(viewer, POST_ID, voteRequest({ optionId: OPTION_A }))
    expect(response.status).toBe(404)
    expect((await response.json()).error.code).toBe('not_found')
    expect(deps.setPollVote).not.toHaveBeenCalled()
  })

  it('refuses a post that is not a poll with the website’s words', async () => {
    const { api, deps } = setup({ before: post({ postType: 'standard', poll: null }) })
    const response = await api.vote(viewer, POST_ID, voteRequest({ optionId: OPTION_A }))
    expect(response.status).toBe(400)
    expect((await response.json()).error).toEqual({ code: 'invalid_request', message: 'We could not record your vote.' })
    expect(deps.setPollVote).not.toHaveBeenCalled()
  })

  it('maps the service’s refusals: an option of another poll (400), a post that went away (404)', async () => {
    const option = setup({ voteError: new Error('feed_poll_option_unavailable') })
    const optionResponse = await option.api.vote(viewer, POST_ID, voteRequest({ optionId: OPTION_A }))
    expect(optionResponse.status).toBe(400)
    expect((await optionResponse.json()).error.message).toBe('We could not record your vote.')

    const gone = setup({ voteError: new Error('feed_interaction_unavailable') })
    expect((await gone.api.vote(viewer, POST_ID, voteRequest({ optionId: OPTION_A }))).status).toBe(404)
  })

  it('lets anything else reach the 500 path (never 401)', async () => {
    const { api } = setup({ voteError: new Error('database unavailable') })
    await expect(api.vote(viewer, POST_ID, voteRequest({ optionId: OPTION_A }))).rejects.toThrow('database unavailable')
  })

  it('answers 404 when the post is gone after the vote', async () => {
    const { api } = setup({ after: null })
    expect((await api.vote(viewer, POST_ID, voteRequest({ optionId: OPTION_A }))).status).toBe(404)
  })
})

describe('GET /feed/new-count', () => {
  it('counts with the website’s query for the member, from the time given', async () => {
    const { api, deps } = setup({ count: 5 })
    const response = await api.newCount(viewer, countRequest('?since=2026-12-22T08:00:00.000Z'))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ count: 5 })
    expect(deps.countNewPosts).toHaveBeenCalledWith(viewer.id, new Date('2026-12-22T08:00:00.000Z'))
  })

  it('accepts any ISO time with an offset, as the website does', async () => {
    const { api, deps } = setup()
    expect((await api.newCount(viewer, countRequest(`?since=${encodeURIComponent('2026-12-22T13:30:00+05:30')}`))).status).toBe(200)
    expect(deps.countNewPosts).toHaveBeenCalledWith(viewer.id, new Date('2026-12-22T08:00:00.000Z'))
  })

  it('refuses a missing or malformed time', async () => {
    const { api, deps } = setup()
    for (const query of ['', '?since=', '?since=yesterday', '?since=2026-12-22', '?since=1734854400000']) {
      const response = await api.newCount(viewer, countRequest(query))
      expect(response.status).toBe(400)
      expect((await response.json()).error.code).toBe('invalid_request')
    }
    expect(deps.countNewPosts).not.toHaveBeenCalled()
  })
})
