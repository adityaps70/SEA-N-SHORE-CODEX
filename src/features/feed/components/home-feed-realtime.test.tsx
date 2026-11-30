import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FeedPage, FeedPost } from '../types'

/**
 * Round ARCH (broadcast fix): a realtime hint that someone in the member's network posted asks the server for the
 * "N new posts" count straight away (at most once per 2 s), instead of the old full-page re-render. Likes and
 * comments don't trigger it; without a realtime connection the 60-second count check is unchanged.
 */
const mocks = vi.hoisted(() => ({
  countNewTopPosts: vi.fn(async () => ({ ok: true as const, count: 2 })),
  listeners: new Set<(signal: { eventType: string }) => void>(),
  realtime: true,
  loadRecentFeedPage: vi.fn(),
  loadTopFeedPage: vi.fn(),
}))

vi.mock('../actions', () => ({
  countNewTopPosts: mocks.countNewTopPosts,
  loadRecentFeedPage: (...args: unknown[]) => mocks.loadRecentFeedPage(...args),
  loadTopFeedPage: (...args: unknown[]) => mocks.loadTopFeedPage(...args),
  setFeedMode: vi.fn(),
}))
vi.mock('@/features/realtime/provider', () => ({
  useOptionalMessagingRealtime: () => mocks.realtime
    ? { subscribe: (listener: (signal: { eventType: string }) => void) => { mocks.listeners.add(listener); return () => mocks.listeners.delete(listener) } }
    : null,
}))
vi.mock('./post-card', () => ({ PostCard: ({ post }: { post: FeedPost }) => <article>{post.body}</article> }))
vi.mock('./feed-people-row', () => ({ FeedPeopleRow: () => null, peopleRowPositions: () => new Set<number>() }))
vi.mock('@/features/network/components/suggestion-deck', () => ({ useSuggestionDeck: () => ({ profiles: [] }) }))
vi.mock('../impressions/use-post-impressions', () => ({ usePostImpressions: () => () => {}, flushPendingImpressions: async () => {} }))
vi.mock('@/components/navigation/intent-link', () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }))

const { HomeFeed, NEW_POSTS_HINT_DEBOUNCE_MS, NEW_POSTS_POLL_MS, isoTimestamp } = await import('./home-feed')

const post: FeedPost = {
  id: '11111111-1111-4111-8111-111111111111', category: 'technical_discussion', body: 'Placeholder post', postType: 'standard',
  createdAt: '2026-11-08T05:00:00.000Z', updatedAt: '2026-11-08T05:00:00.000Z',
  author: { id: 'author-1', slug: 'author-1', fullName: 'Fixture Author', avatarPath: null, headline: null, rank: null, currentCompany: null },
  media: null, poll: null, likeCount: 0, viewerLiked: false, commentCount: 0, viewerSaved: false, comments: [],
}
const page: FeedPage = { posts: [post], nextCursor: null }

class MockIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() { return [] }
  root = null
  rootMargin = ''
  thresholds = [0]
}

function hint(eventType: string) {
  for (const listener of mocks.listeners) listener({ eventType })
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false })
  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
  mocks.listeners.clear()
  mocks.realtime = true
  mocks.countNewTopPosts.mockClear()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('HomeFeed realtime "new posts" hint', () => {
  it('asks for the count once per 2 s when a network member posts or reposts, not on likes or comments', async () => {
    render(<HomeFeed initialMode="recent" initialRecentPage={page} suggestions={[]} />)
    expect(mocks.listeners.size).toBe(1)

    act(() => {
      hint('feed.post_reaction_changed')
      hint('feed.post_comments_changed')
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(NEW_POSTS_HINT_DEBOUNCE_MS + 10) })
    expect(mocks.countNewTopPosts).not.toHaveBeenCalled()

    act(() => {
      hint('feed.post_created')
      hint('feed.post_reposted')
      hint('feed.post_created')
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(NEW_POSTS_HINT_DEBOUNCE_MS + 10) })
    expect(mocks.countNewTopPosts).toHaveBeenCalledTimes(1)
    expect(mocks.countNewTopPosts).toHaveBeenCalledWith({ since: post.createdAt })
  })

  it('keeps the 60-second count check without a realtime connection, and stops listening on unmount', async () => {
    mocks.realtime = false
    const view = render(<HomeFeed initialMode="recent" initialRecentPage={page} suggestions={[]} />)
    expect(mocks.listeners.size).toBe(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(NEW_POSTS_POLL_MS + 10) })
    expect(mocks.countNewTopPosts).toHaveBeenCalledTimes(1)
    view.unmount()

    mocks.realtime = true
    const second = render(<HomeFeed initialMode="recent" initialRecentPage={page} suggestions={[]} />)
    expect(mocks.listeners.size).toBe(1)
    second.unmount()
    expect(mocks.listeners.size).toBe(0)
  })
})

// Realtime run 46381081519 (seanshore.net): the count action answered ok: false, because the page sent the newest
// Recent post's createdAt as it arrived from the server, a Date. The page now always sends ISO text.
describe('HomeFeed "new posts" in Recent', () => {
  const topPage = (): FeedPage => ({ posts: [], nextCursor: null, top: { sessionId: 'session', visitId: 'visit', nextPosition: null, stage: 'caught_up', caughtUp: true, coldStart: true, snapshotAt: '2026-11-08T04:00:00.000Z' } })

  it('asks with ISO text when the newest post\'s createdAt arrived as a Date, and shows the count', async () => {
    mocks.countNewTopPosts.mockImplementationOnce(async () => ({ ok: true as const, count: 1 }))
    const fromServer = { ...post, createdAt: new Date(post.createdAt) as unknown as string }
    render(<HomeFeed initialMode="recent" initialRecentPage={{ posts: [fromServer], nextCursor: null }} suggestions={[]} />)
    act(() => { hint('feed.post_created') })
    await act(async () => { await vi.advanceTimersByTimeAsync(NEW_POSTS_HINT_DEBOUNCE_MS + 10) })
    expect(mocks.countNewTopPosts).toHaveBeenCalledWith({ since: '2026-11-08T05:00:00.000Z' })
    expect(screen.getByRole('button', { name: '1 new post' })).toBeTruthy()
  })

  it('normalises any time to ISO text and drops what is not a time', () => {
    expect(isoTimestamp(new Date('2026-11-08T05:00:00.123Z'))).toBe('2026-11-08T05:00:00.123Z')
    expect(isoTimestamp('2026-11-08T10:30:00.123+05:30')).toBe('2026-11-08T05:00:00.123Z')
    expect(isoTimestamp('not a time')).toBeNull()
    expect(isoTimestamp(undefined)).toBeNull()
    expect(isoTimestamp(null)).toBeNull()
  })

  it('a Top answer arriving after the switch to Recent does not end Recent while it is still loading', async () => {
    let answerTop: (value: unknown) => void = () => {}
    let answerRecent: (value: unknown) => void = () => {}
    mocks.loadTopFeedPage.mockImplementationOnce(() => new Promise((resolve) => { answerTop = resolve }))
    mocks.loadRecentFeedPage.mockImplementationOnce(() => new Promise((resolve) => { answerRecent = resolve }))
    render(<HomeFeed initialMode="top" initialRecentPage={null} suggestions={[]} />)
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Recent' })) })
    await act(async () => { answerTop({ ok: true, page: topPage() }) })
    expect(screen.queryByText("You've reached the end of Recent")).toBeNull()
    await act(async () => { answerRecent({ ok: true, page: { posts: [post], nextCursor: null, recent: { dividerBeforePostId: null } } }) })
    expect(document.querySelectorAll('article')).toHaveLength(1)
    expect(screen.getByText("You've reached the end of Recent")).toBeTruthy()
  })
})
