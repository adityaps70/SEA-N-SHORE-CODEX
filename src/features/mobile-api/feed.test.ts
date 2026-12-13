import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { FeedPage, FeedPost } from '@/features/feed/types'
import type { PublicProfile } from '@/features/profiles/types'
import { createMobileFeed, decodeNext, encodeNext, toMobilePost } from './feed'
import { createMobileProfiles, toMobileProfile } from './profiles'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const author = { id: '00000000-0000-4000-8000-000000000002', slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: 'avatars/a.webp', avatarUrl: 'https://cdn.example/a.webp', headline: 'Second Officer', rank: 'second_officer', currentCompany: null }

function post(overrides: Partial<FeedPost> = {}): FeedPost {
  return {
    id: '00000000-0000-4000-8000-0000000000a1',
    category: 'general' as FeedPost['category'],
    body: 'Fair winds',
    postType: 'standard',
    createdAt: '2026-12-10T08:00:00.000Z',
    updatedAt: '2026-12-10T08:00:00.000Z',
    author,
    media: null,
    mediaItems: [
      { storagePath: 'p/1.webp', mimeType: 'image/webp', altText: 'Bridge at dawn', signedUrl: 'https://cdn.example/1.webp' },
      { storagePath: 'p/2.pdf', mimeType: 'application/pdf', altText: null, signedUrl: null, fileName: 'cert.pdf' },
    ],
    poll: null,
    reactionCount: 4,
    viewerReaction: 'celebrate' as FeedPost['viewerReaction'],
    likeCount: 1,
    viewerLiked: true,
    commentCount: 2,
    viewerSaved: false,
    viewerOwns: false,
    comments: [],
    rank: { reasons: ['You follow Placeholder Member'], repostedBy: null },
    ...overrides,
  }
}

const page = (posts: FeedPost[], extra: Partial<FeedPage> = {}): FeedPage => ({ posts, nextCursor: null, ...extra })

function setup(options: { home?: 'v1' | 'recent' | 'top'; profile?: PublicProfile | null } = {}) {
  const cursor = { createdAt: '2026-12-10T08:00:00.000Z', id: '00000000-0000-4000-8000-0000000000a1' }
  const queries = {
    getHomeFeed: vi.fn(async () => options.home === 'top' ? { mode: 'top' as const, page: null } : { mode: (options.home ?? 'recent') as 'recent', page: page([post()], { nextCursor: cursor }) }),
    getTopFeedPage: vi.fn(async () => page([post()], { top: { sessionId: 's-1', visitId: 'v', nextPosition: 12, stage: 'ranked', caughtUp: false, coldStart: false, snapshotAt: '2026-12-10T08:00:00.000Z' } })),
    getRecentFeedPage: vi.fn(async () => page([post()])),
    getFeedPage: vi.fn(async () => page([post()])),
    getPostsByAuthor: vi.fn(async () => [post()]),
  }
  const profiles = { getAwsPublicProfileBySlug: vi.fn(async () => options.profile === undefined ? profile() : options.profile) }
  const feedQueriesFor = vi.fn(() => queries)
  const profileQueriesFor = vi.fn(() => profiles)
  return { feed: createMobileFeed({ feedQueriesFor, profileQueriesFor }), profiles: createMobileProfiles({ profileQueriesFor }), queries, profileQueries: profiles, feedQueriesFor, cursor }
}

function profile(overrides: Partial<PublicProfile> = {}): PublicProfile {
  return {
    id: author.id, slug: author.slug, profileType: 'individual' as PublicProfile['profileType'], fullName: author.fullName,
    avatarPath: 'avatars/a.webp', avatarUrl: 'https://cdn.example/a.webp', coverPath: null, coverUrl: null,
    location: 'Mumbai', headline: 'Second Officer', summary: 'Ten years at sea.', rank: 'Second Officer',
    currentCompany: 'Placeholder Shipping', currentOrganization: { id: 'o', slug: 'placeholder-shipping', name: 'Placeholder Shipping', logoUrl: null, verified: true } as PublicProfile['currentOrganization'],
    currentVessel: null, sailingExperienceYears: 10, vesselTypes: ['bulk_carrier'], tradingAreas: ['asia'],
    shoreCareerPreference: false, availability: null, skills: ['ECDIS'],
    ...overrides,
  }
}

const request = (query = '') => new Request(`https://seanshore.net/api/mobile/v1/feed${query}`)
async function body<T>(response: Response) { return response.json() as Promise<T> }

describe('the app’s post shape', () => {
  it('keeps only listed fields, signed media only, and the viewer’s own state', () => {
    const original = post({ id: '00000000-0000-4000-8000-0000000000b2', body: 'Original' })
    const mobile = toMobilePost(post({
      repostOf: { id: original.id, category: original.category, body: original.body, postType: 'standard', createdAt: original.createdAt, updatedAt: original.updatedAt, author, media: null, poll: null },
    }))
    expect(mobile).toMatchObject({
      id: post().id, body: 'Fair winds', editedAt: null,
      author: { slug: 'placeholder.member', fullName: 'Placeholder Member', avatarUrl: 'https://cdn.example/a.webp' },
      media: [{ kind: 'image', url: 'https://cdn.example/1.webp', altText: 'Bridge at dawn' }],
      counts: { reactions: 4, comments: 2 },
      viewer: { reaction: 'celebrate', saved: false, owns: false },
      reasons: ['You follow Placeholder Member'],
      repostOf: { id: '00000000-0000-4000-8000-0000000000b2', body: 'Original' },
    })
    expect(mobile.media).toHaveLength(1)
    expect(JSON.stringify(mobile)).not.toContain('storagePath')
    expect(JSON.stringify(mobile)).not.toContain('avatars/a.webp')
    expect(mobile).not.toHaveProperty('comments')
  })

  it('marks edits and orders poll options', () => {
    const mobile = toMobilePost(post({
      updatedAt: '2026-12-11T08:00:00.000Z',
      postType: 'poll',
      poll: { options: [{ id: 'b', label: 'B', position: 2, voteCount: 1 }, { id: 'a', label: 'A', position: 1, voteCount: 3 }], totalVotes: 4, viewerOptionId: 'a' },
    }))
    expect(mobile.editedAt).toBe('2026-12-11T08:00:00.000Z')
    expect(mobile.poll).toEqual({ options: [{ id: 'a', label: 'A', votes: 3 }, { id: 'b', label: 'B', votes: 1 }], totalVotes: 4, viewerOptionId: 'a' })
  })
})

describe('GET /api/mobile/v1/feed', () => {
  it('reads the feed as the bearer-token member, in the mode they chose, with an opaque next token', async () => {
    const { feed, feedQueriesFor, cursor } = setup()
    const result = await body<{ posts: unknown[]; next: string; caughtUp: boolean }>(await feed.home(viewer, request()))
    expect(feedQueriesFor).toHaveBeenCalledWith(viewer)
    expect(result.posts).toHaveLength(1)
    expect(decodeNext(result.next)).toEqual({ mode: 'recent', cursor })
    expect(result.caughtUp).toBe(false)
  })

  it('loads "Top for you" pages through the snapshot session and position', async () => {
    const { feed, queries } = setup({ home: 'top' })
    const first = await body<{ next: string }>(await feed.home(viewer, request()))
    expect(decodeNext(first.next)).toEqual({ mode: 'top', sessionId: 's-1', position: 12 })
    await feed.home(viewer, request(`?next=${first.next}`))
    expect(queries.getTopFeedPage).toHaveBeenLastCalledWith({ sessionId: 's-1', position: 12 })
  })

  it('follows next tokens for newest-first pages, and refuses a bad token', async () => {
    const { feed, queries, cursor } = setup()
    await feed.home(viewer, request(`?next=${encodeNext({ mode: 'recent', cursor })}`))
    expect(queries.getRecentFeedPage).toHaveBeenCalledWith({ cursor })
    await feed.home(viewer, request(`?next=${encodeNext({ mode: 'v1', cursor })}`))
    expect(queries.getFeedPage).toHaveBeenCalledWith({ cursor })
    const bad = await feed.home(viewer, request('?next=not-a-token'))
    expect(bad.status).toBe(400)
    expect(decodeNext(Buffer.from(JSON.stringify({ mode: 'recent', cursor: { createdAt: 'x', id: 'y' } })).toString('base64url'))).toBeNull()
  })

  it('says when the end is reached', async () => {
    const { feed, queries } = setup()
    queries.getHomeFeed.mockResolvedValueOnce({ mode: 'recent', page: page([]) })
    expect(await body(await feed.home(viewer, request()))).toEqual({ posts: [], next: null, caughtUp: true })
  })
})

describe('profiles', () => {
  it('shows a profile as the website shows it to this viewer, with no contact details', async () => {
    const { profiles, profileQueries } = setup()
    const response = await profiles.bySlug(viewer, 'placeholder.member')
    expect(profileQueries.getAwsPublicProfileBySlug).toHaveBeenCalledWith('placeholder.member')
    const result = await body<{ profile: Record<string, unknown> }>(response)
    expect(result.profile).toMatchObject({ slug: 'placeholder.member', currentCompany: { name: 'Placeholder Shipping', organizationSlug: 'placeholder-shipping' }, isViewer: false })
    expect(Object.keys(result.profile)).not.toContain('contactVisibility')
    expect(toMobileProfile(profile({ id: viewer.id }), viewer.id).isViewer).toBe(true)
  })

  it('is missing when the website’s would be (blocked, suspended, not onboarded), and for absurd slugs', async () => {
    const { profiles, feed, queries } = setup({ profile: null })
    expect((await profiles.bySlug(viewer, 'someone')).status).toBe(404)
    expect((await feed.authorPosts(viewer, 'someone')).status).toBe(404)
    expect(queries.getPostsByAuthor).not.toHaveBeenCalled()
    expect((await profiles.bySlug(viewer, 'x'.repeat(101))).status).toBe(404)
  })

  it('lists a member’s posts by their profile id', async () => {
    const { feed, queries } = setup()
    const result = await body<{ posts: unknown[] }>(await feed.authorPosts(viewer, 'placeholder.member'))
    expect(queries.getPostsByAuthor).toHaveBeenCalledWith(author.id)
    expect(result.posts).toHaveLength(1)
  })
})
