import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { FeedPage, FeedPost } from '@/features/feed/types'
import type { PublicProfile } from '@/features/profiles/types'
import { createMobileFeed, decodeNext, encodeNext, toMobileAuthor, toMobilePost, toMobilePosts, type MobileVideoUrls } from './feed'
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

const VIDEO = '00000000-0000-4000-8000-000000000002/00000000-0000-4000-8000-0000000000a1/00000000-0000-4000-8000-0000000000c3.mp4'

function videoUrls(signed = true) {
  const videos = {
    videoUrl: vi.fn((path: string, mimeType: string) => signed && mimeType.startsWith('video/') ? `/m/f/${path.length}/file.mp4?Signature=s` : null),
    posterUrls: vi.fn(async (paths: string[]) => new Map(paths.map((path) => [path, `https://media.example/${path.replace('.mp4', '.poster.jpg')}?X-Amz-Signature=p`]))),
  } satisfies MobileVideoUrls
  return videos
}

function setup(options: { home?: 'v1' | 'recent' | 'top'; profile?: PublicProfile | null } = {}) {
  const cursor = { createdAt: '2026-12-10T08:00:00.000Z', id: '00000000-0000-4000-8000-0000000000a1' }
  const queries = {
    getHomeFeed: vi.fn(async () => options.home === 'top' ? { mode: 'top' as const, page: null } : { mode: (options.home ?? 'recent') as 'recent', page: page([post()], { nextCursor: cursor }) }),
    getTopFeedPage: vi.fn(async () => page([post()], { top: { sessionId: 's-1', visitId: 'v', nextPosition: 12, stage: 'ranked', caughtUp: false, coldStart: false, snapshotAt: '2026-12-10T08:00:00.000Z' } })),
    getRecentFeedPage: vi.fn(async () => page([post()])),
    getFeedPage: vi.fn(async () => page([post()])),
    getPostsByAuthor: vi.fn(async () => [post()]),
    getPostById: vi.fn(async (id: string): Promise<FeedPost | null> => id === post().id ? post() : null),
  }
  const profiles = { getAwsPublicProfileBySlug: vi.fn(async () => options.profile === undefined ? profile() : options.profile) }
  const feedQueriesFor = vi.fn(() => queries)
  const profileQueriesFor = vi.fn(() => profiles)
  const videos = videoUrls()
  const hashtagFromParam = vi.fn((raw: string) => /^#?[a-z0-9_]{1,64}$/i.test(raw) ? raw.replace(/^#/, '').toLowerCase() : null)
  const organizationIdForSlug = vi.fn(async (slug: string) => slug === 'placeholder-shipping' ? 'company-1' : null)
  return { organizationIdForSlug, feed: createMobileFeed({ feedQueriesFor, profileQueriesFor, videos, hashtagFromParam, organizationIdForSlug }), profiles: createMobileProfiles({ profileQueriesFor, relationshipFor: vi.fn(async () => ({ following: false, connection: { kind: 'none' as const, connectionId: null } })), networkSummary: vi.fn(async () => null) }), queries, profileQueries: profiles, feedQueriesFor, cursor, videos }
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
  describe('C4: who posted for an organization', () => {
    const organization = { id: '00000000-0000-4000-8000-0000000000d1', slug: 'placeholder-shipping', name: 'Placeholder Shipping', logoUrl: 'https://cdn.example/logo.webp' }
    const asOrganization = { id: 'placeholder-shipping', slug: 'placeholder-shipping', fullName: 'Placeholder Shipping', avatarUrl: 'https://cdn.example/logo.webp', headline: null, rank: null, currentOrganization: null, foundingMember: false }

    it('gives an ordinary member the organization in `author`, never the person, and never null', () => {
      // The scorer's own lines never name the person on an organization post (feed-scorer.test.ts).
      const mobile = toMobilePost(post({ organization, rank: { reasons: ['From Placeholder Shipping, which you follow'], repostedBy: null } }))
      expect(mobile.author).toEqual(asOrganization)
      expect(mobile.organization).toEqual({ slug: 'placeholder-shipping', name: 'Placeholder Shipping', logoUrl: 'https://cdn.example/logo.webp' })
      const sent = JSON.stringify(mobile)
      expect(sent).not.toContain('Placeholder Member')
      expect(sent).not.toContain('placeholder.member')
      expect(sent).not.toContain(author.id)
      expect(sent).not.toContain(organization.id)
    })

    it('keeps the real person for those the website names them to: the poster and anyone who may edit or delete', () => {
      for (const rights of [{ viewerOwns: true }, { viewerCanEdit: true }, { viewerCanDelete: true }]) {
        expect(toMobilePost(post({ organization, ...rights })).author).toMatchObject({ id: author.id, slug: 'placeholder.member', fullName: 'Placeholder Member' })
      }
    })

    it('fills the original inside a repost with the organization for everyone, even the repost’s own author', () => {
      const original = { id: '00000000-0000-4000-8000-0000000000b2', category: 'general' as FeedPost['category'], body: 'Original', postType: 'standard' as const, createdAt: '2026-12-10T08:00:00.000Z', updatedAt: '2026-12-10T08:00:00.000Z', author, media: null, poll: null, organization }
      const mobile = toMobilePost(post({ viewerOwns: true, viewerCanEdit: true, viewerCanDelete: true, repostOf: original }))
      expect(mobile.repostOf?.author).toEqual(asOrganization)
      expect(mobile.author).toMatchObject({ slug: 'placeholder.member' })
    })

    it('leaves a person’s own post alone', () => {
      expect(toMobilePost(post()).author).toMatchObject({ id: author.id, slug: 'placeholder.member' })
    })
  })

  it('says who can see the post, members only when the post does not say', () => {
    expect(toMobilePost(post({ audience: 'anyone' })).audience).toBe('anyone')
    expect(toMobilePost(post({ audience: 'members' })).audience).toBe('members')
    expect(toMobilePost(post()).audience).toBe('members')
  })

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
      viewer: { reaction: 'celebrate', saved: false, owns: false, canEdit: false, canDelete: false, followsAuthor: null },
      reasons: ['You follow Placeholder Member'],
      repostOf: { id: '00000000-0000-4000-8000-0000000000b2', body: 'Original' },
    })
    expect(mobile.media).toHaveLength(1)
    expect(JSON.stringify(mobile)).not.toContain('storagePath')
    expect(JSON.stringify(mobile)).not.toContain('avatars/a.webp')
    expect(mobile).not.toHaveProperty('comments')
  })

  it('lists the "@" mentions (slug and name only) and how many of each reaction, for the app to link and show them', () => {
    const mobile = toMobilePost(post({
      body: 'Happy birthday @Prakhar Pathak from @Sea N Shore',
      mentions: [{ profileId: '00000000-0000-4000-8000-0000000000c1', slug: 'prakhar', fullName: 'Prakhar Pathak' }],
      organizationMentions: [{ companyId: '00000000-0000-4000-8000-0000000000c2', slug: 'sea-n-shore', name: 'Sea N Shore', logoUrl: 'https://cdn.example/logo.webp' }],
      reactionSummary: { like: 1, support: 2, respect: 0, on_point: 1 },
    }))
    expect(mobile.mentions).toEqual([{ slug: 'prakhar', fullName: 'Prakhar Pathak' }])
    expect(mobile.organizationMentions).toEqual([{ slug: 'sea-n-shore', name: 'Sea N Shore' }])
    expect(mobile.counts.byReaction).toEqual({ like: 1, support: 2, respect: 0, on_point: 1 })
    // Internal ids stay on the server.
    expect(JSON.stringify(mobile)).not.toContain('00000000-0000-4000-8000-0000000000c1')
    // A post loaded without its summary counts its likes as likes.
    expect(toMobilePost(post({ reactionSummary: undefined, likeCount: 3 })).counts.byReaction).toEqual({ like: 3, support: 0, respect: 0, on_point: 0 })
    expect(toMobilePost(post({ mentions: undefined })).mentions).toEqual([])
  })

  it('never says "Edited" (posts have no edit time; updated_at moves on unrelated updates) and orders poll options', () => {
    const mobile = toMobilePost(post({
      updatedAt: '2026-12-11T08:00:00.000Z',
      postType: 'poll',
      poll: { options: [{ id: 'b', label: 'B', position: 2, voteCount: 1 }, { id: 'a', label: 'A', position: 1, voteCount: 3 }], totalVotes: 4, viewerOptionId: 'a' },
    }))
    expect(mobile.editedAt).toBeNull()
    // The database driver hands back Date objects: two equal times are still not an edit.
    expect(toMobilePost(post({ createdAt: new Date(0) as unknown as string, updatedAt: new Date(0) as unknown as string })).editedAt).toBeNull()
    expect(mobile.poll).toEqual({ options: [{ id: 'a', label: 'A', votes: 3 }, { id: 'b', label: 'B', votes: 1 }], totalVotes: 4, viewerOptionId: 'a' })
  })

  it('gives photos no poster', () => {
    expect(toMobilePost(post()).media).toEqual([
      { id: null, kind: 'image', url: 'https://cdn.example/1.webp', mimeType: 'image/webp', altText: 'Bridge at dawn', fileName: null, posterUrl: null, pageCount: null },
    ])
  })
})

describe('authors', () => {
  it('carries the current organisation the website’s post card shows under the name, on the post and its repost', () => {
    const working = { ...author, currentCompany: 'Placeholder Shipping' }
    const original = post({ id: '00000000-0000-4000-8000-0000000000b2', author: working })
    const mobile = toMobilePost(post({
      author: working,
      repostOf: { id: original.id, category: original.category, body: original.body, postType: 'standard', createdAt: original.createdAt, updatedAt: original.updatedAt, author: working, media: null, poll: null },
    }))
    expect(mobile.author).toEqual({
      id: author.id, slug: author.slug, fullName: author.fullName, avatarUrl: author.avatarUrl, headline: author.headline, rank: author.rank,
      currentOrganization: 'Placeholder Shipping', foundingMember: false,
    })
    expect(mobile.repostOf?.author.currentOrganization).toBe('Placeholder Shipping')
    expect(toMobilePost(post()).author.currentOrganization).toBeNull()
  })
})

describe('videos', () => {
  const video = { storagePath: VIDEO, mimeType: 'video/mp4', altText: 'Mooring', signedUrl: `/api/feed-media/${VIDEO}`, fileName: 'mooring.mp4' }

  it('plays from the signed media-CDN copy with its poster, never the cookie-checked /api/feed-media route', async () => {
    const videos = videoUrls()
    const [mobile] = await toMobilePosts([post({ mediaItems: [video] })], videos)
    expect(mobile!.media).toEqual([{
      id: null, kind: 'video', url: `/m/f/${VIDEO.length}/file.mp4?Signature=s`, mimeType: 'video/mp4', altText: 'Mooring', fileName: 'mooring.mp4',
      posterUrl: `https://media.example/${VIDEO.replace('.mp4', '.poster.jpg')}?X-Amz-Signature=p`, pageCount: null,
    }])
    expect(JSON.stringify(mobile)).not.toContain('/api/feed-media')
    expect(videos.videoUrl).toHaveBeenCalledWith(VIDEO, 'video/mp4')
    expect(videos.posterUrls).toHaveBeenCalledTimes(1)
    expect(videos.posterUrls).toHaveBeenCalledWith([VIDEO])
  })

  it('shows no poster when the video has none, and looks posters up once a page (reposted originals included)', async () => {
    const videos = videoUrls()
    videos.posterUrls.mockResolvedValueOnce(new Map())
    const original = post({ id: '00000000-0000-4000-8000-0000000000b2', mediaItems: [video] })
    const repost = post({
      mediaItems: [],
      repostOf: { id: original.id, category: original.category, body: '', postType: 'standard', createdAt: original.createdAt, updatedAt: original.updatedAt, author, media: null, mediaItems: [video], poll: null },
    })
    const [first, second] = await toMobilePosts([repost, original], videos)
    expect(first!.repostOf!.media[0]).toMatchObject({ kind: 'video', posterUrl: null })
    expect(second!.media[0]).toMatchObject({ kind: 'video', posterUrl: null })
    expect(videos.posterUrls).toHaveBeenCalledTimes(1)
    expect(videos.posterUrls).toHaveBeenCalledWith([VIDEO])
  })

  it('leaves a video out when the media CDN cannot sign it (and looks up no poster for it)', async () => {
    const videos = videoUrls(false)
    const [mobile] = await toMobilePosts([post({ mediaItems: [video, { storagePath: 'p/1.webp', mimeType: 'image/webp', altText: null, signedUrl: 'https://cdn.example/1.webp' }] })], videos)
    expect(mobile!.media.map((item) => item.kind)).toEqual(['image'])
    expect(videos.posterUrls).not.toHaveBeenCalled()
    expect(toMobilePost(post({ mediaItems: [video] })).media).toEqual([])
  })

  it('signs videos in the home feed and on profiles', async () => {
    const { feed, queries, videos } = setup()
    queries.getHomeFeed.mockResolvedValueOnce({ mode: 'recent', page: page([post({ mediaItems: [video] })]) })
    const home = await body<{ posts: { media: { url: string }[] }[] }>(await feed.home(viewer, request()))
    expect(home.posts[0]!.media[0]!.url).toContain('/m/f/')
    queries.getPostsByAuthor.mockResolvedValueOnce([post({ mediaItems: [video] })])
    const mine = await body<{ posts: { media: { posterUrl: string | null }[] }[] }>(await feed.authorPosts(viewer, 'placeholder.member'))
    expect(mine.posts[0]!.media[0]!.posterUrl).toContain('.poster.jpg')
    expect(videos.posterUrls).toHaveBeenCalledTimes(2)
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
    expect(await body(await feed.home(viewer, request()))).toEqual({ posts: [], next: null, caughtUp: true, mode: 'recent', modeSwitch: true })
  })

  it('says on every page which feed it is, as the website’s Top for you · Recent switch shows it', async () => {
    const mode = async (response: Response) => {
      const { mode, modeSwitch } = await body<{ mode: string; modeSwitch: boolean }>(response)
      return { mode, modeSwitch }
    }
    const top = setup({ home: 'top' })
    const firstTop = await body<{ next: string }>(await top.feed.home(viewer, request()))
    expect(firstTop).toMatchObject({ mode: 'top', modeSwitch: true })
    expect(await mode(await top.feed.home(viewer, request(`?next=${firstTop.next}`)))).toEqual({ mode: 'top', modeSwitch: true })

    const recent = setup({ home: 'recent' })
    const firstRecent = await body<{ next: string }>(await recent.feed.home(viewer, request()))
    expect(firstRecent).toMatchObject({ mode: 'recent', modeSwitch: true })
    expect(await mode(await recent.feed.home(viewer, request(`?next=${firstRecent.next}`)))).toEqual({ mode: 'recent', modeSwitch: true })

    // The ranked feed switched off for the member: the website shows a plain newest-first feed with no switch.
    const plain = setup({ home: 'v1' })
    const firstPlain = await body<{ next: string }>(await plain.feed.home(viewer, request()))
    expect(firstPlain).toMatchObject({ mode: 'recent', modeSwitch: false })
    expect(decodeNext(firstPlain.next)).toMatchObject({ mode: 'v1' })
    expect(await mode(await plain.feed.home(viewer, request(`?next=${firstPlain.next}`)))).toEqual({ mode: 'recent', modeSwitch: false })
  })

  it('leaves the switch off other feeds (hashtag and organisation pages)', async () => {
    const { feed } = setup()
    const tag = await body(await feed.hashtagPosts(viewer, 'bridgewatch', new Request('https://seanshore.net/api/mobile/v1/hashtags/bridgewatch/posts')))
    expect(tag).not.toHaveProperty('mode')
    expect(tag).not.toHaveProperty('modeSwitch')
  })
})

describe('GET /api/mobile/v1/hashtags/:tag/posts', () => {
  const tagRequest = (query = '') => new Request(`https://seanshore.net/api/mobile/v1/hashtags/x/posts${query}`)

  it('reads the website’s hashtag page (newest first) for the normalised tag, with its own next token', async () => {
    const { feed, queries, feedQueriesFor, cursor } = setup()
    queries.getFeedPage.mockResolvedValueOnce(page([post()], { nextCursor: cursor }))
    const first = await body<{ posts: unknown[]; next: string; caughtUp: boolean }>(await feed.hashtagPosts(viewer, 'BridgeWatch', tagRequest()))
    expect(feedQueriesFor).toHaveBeenCalledWith(viewer)
    expect(queries.getFeedPage).toHaveBeenCalledWith({ hashtag: 'bridgewatch' })
    expect(first.posts).toHaveLength(1)
    expect(first.caughtUp).toBe(false)
    expect(decodeNext(first.next)).toEqual({ mode: 'hashtag', cursor })

    const second = await body<{ next: string | null; caughtUp: boolean }>(await feed.hashtagPosts(viewer, 'bridgewatch', tagRequest(`?next=${first.next}`)))
    expect(queries.getFeedPage).toHaveBeenLastCalledWith({ hashtag: 'bridgewatch', cursor })
    expect(second).toMatchObject({ next: null, caughtUp: true })
  })

  it('is missing for a tag the website would 404, and refuses another feed’s token (and the home feed refuses its)', async () => {
    const { feed, queries, cursor } = setup()
    expect((await feed.hashtagPosts(viewer, 'not a tag!', tagRequest())).status).toBe(404)
    expect((await feed.hashtagPosts(viewer, 'x'.repeat(201), tagRequest())).status).toBe(404)
    expect((await feed.hashtagPosts(viewer, 'ok', tagRequest(`?next=${encodeNext({ mode: 'recent', cursor })}`))).status).toBe(400)
    expect(queries.getFeedPage).not.toHaveBeenCalled()
    expect((await feed.home(viewer, request(`?next=${encodeNext({ mode: 'hashtag', cursor })}`))).status).toBe(400)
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

describe('GET /api/mobile/v1/organizations/:slug/posts', () => {
  const orgRequest = (query = '') => new Request(`https://seanshore.net/api/mobile/v1/organizations/x/posts${query}`)

  it('reads the organisation page’s posts (newest first) with its own next token', async () => {
    const { feed, queries, cursor, organizationIdForSlug } = setup()
    queries.getFeedPage.mockResolvedValueOnce(page([post()], { nextCursor: cursor }))
    const first = await body<{ posts: unknown[]; next: string }>(await feed.organizationPosts(viewer, 'placeholder-shipping', orgRequest()))
    expect(organizationIdForSlug).toHaveBeenCalledWith('placeholder-shipping')
    expect(queries.getFeedPage).toHaveBeenCalledWith({ companyId: 'company-1' })
    expect(decodeNext(first.next)).toEqual({ mode: 'organization', cursor })
    await feed.organizationPosts(viewer, 'placeholder-shipping', orgRequest(`?next=${first.next}`))
    expect(queries.getFeedPage).toHaveBeenLastCalledWith({ companyId: 'company-1', cursor })
  })

  it('is missing for an unknown or closed organisation, and refuses other feeds’ tokens (and they refuse its)', async () => {
    const { feed, queries, cursor } = setup()
    expect((await feed.organizationPosts(viewer, 'closed-or-unknown', orgRequest())).status).toBe(404)
    expect((await feed.organizationPosts(viewer, 'placeholder-shipping', orgRequest(`?next=${encodeNext({ mode: 'hashtag', cursor })}`))).status).toBe(400)
    expect(queries.getFeedPage).not.toHaveBeenCalled()
    expect((await feed.home(viewer, request(`?next=${encodeNext({ mode: 'organization', cursor })}`))).status).toBe(400)
    expect((await feed.hashtagPosts(viewer, 'ok', new Request(`https://seanshore.net/x?next=${encodeNext({ mode: 'organization', cursor })}`))).status).toBe(400)
  })
})

describe('GET /api/mobile/v1/posts/:id', () => {
  it('returns one post the viewer may see, and is missing otherwise', async () => {
    const { feed, queries } = setup()
    const found = await body<{ post: { id: string } }>(await feed.post(viewer, post().id))
    expect(found.post.id).toBe(post().id)
    expect((await feed.post(viewer, '00000000-0000-4000-8000-00000000ffff')).status).toBe(404)
    expect((await feed.post(viewer, 'not-a-uuid')).status).toBe(404)
    expect(queries.getPostById).toHaveBeenCalledTimes(2)
  })
})

describe('authors: Founding Member badge (owner, 28 Dec 2026)', () => {
  it('carries foundingMember from the website’s author, false otherwise', () => {
    expect(toMobileAuthor({ ...author, foundingMember: true }).foundingMember).toBe(true)
    expect(toMobileAuthor(author).foundingMember).toBe(false)
    expect(toMobilePost(post({ author: { ...author, foundingMember: true } })).author.foundingMember).toBe(true)
  })
})
