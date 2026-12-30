// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { toMobilePost } from '@/features/mobile-api/feed'
import { MOBILE_NOTIFICATION_TYPES } from '@/features/mobile-api/notifications'
import { notificationMatchesFilter } from '@/features/notifications/filters'
import { IMPORTANT_TYPES } from '@/features/notifications/grouping'
import { emptiedByFailedVideo, mapFeedPost, type FeedPostRow } from './mappers'
import type { FeedRepository } from './repository'

/**
 * iPhone videos (owner, 30 Dec 2026): a video whose conversion failed is shown only to its author (with what to do).
 * Every other member, and signed-out visitors, get the post's text and other content without it: the home and
 * organization feeds, profiles, the post page (direct link, which is also where search and notifications lead),
 * reposts that embed it, and the app. A post left with nothing else is hidden from them. Placeholder data only.
 */
const authorId = '11111111-1111-4111-8111-111111111111'
const viewerId = '22222222-2222-4222-8222-222222222222'
const POST = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const REPOST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const failedPath = `${authorId}/${POST}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.mp4`
const photoPath = `${authorId}/${POST}/dddddddd-dddd-4ddd-8ddd-dddddddddddd.webp`

function profile(id: string) {
  return { id, slug: id === authorId ? 'placeholder-author' : 'placeholder-viewer', full_name: 'Placeholder Member', avatar_path: null, headline: null, maritime_profiles: null }
}

function row(overrides: Partial<FeedPostRow> = {}): FeedPostRow {
  return {
    id: POST,
    category: 'technical_discussion',
    body: 'Placeholder text about the video.',
    post_type: 'standard',
    created_at: '2027-01-05T10:00:00.000Z',
    updated_at: '2027-01-05T10:00:00.000Z',
    profiles: profile(authorId),
    post_media: [{ id: 'm1', storage_path: failedPath, mime_type: 'video/mp4', alt_text: null, position: 0 }],
    post_polls: null,
    post_reactions: { count: 0 },
    post_comment_count: { count: 0 },
    ...overrides,
  } as FeedPostRow
}

const urls = new Map([
  [failedPath, `/api/feed-media?path=x&conversion=failed`],
  [photoPath, 'https://cdn.example.test/photo.webp'],
])
const emptyViewer = { postReactions: new Map(), likedPostIds: new Set<string>(), savedPostIds: new Set<string>(), pollVotes: new Map<string, string>() }

function queriesFor(rows: FeedPostRow[], repostSources: FeedPostRow[] = [], viewer = viewerId) {
  const repository = {
    listFeedRows: vi.fn(async () => rows),
    listAuthorRows: vi.fn(async () => rows),
    getPostRow: vi.fn(async () => rows[0] ?? null),
    getPublicPostRow: vi.fn(async () => rows[0] ?? null),
    listPublicAuthorRows: vi.fn(async () => rows),
    postExists: vi.fn(async () => true),
    listRepostSourceRows: vi.fn(async () => repostSources),
    listPublicRepostSourceRows: vi.fn(async () => repostSources),
    getViewerState: vi.fn(async () => emptyViewer),
    getComments: vi.fn(async () => []),
    getNewestCommentPreview: vi.fn(async () => ({ rows: [], counts: new Map() })),
  } as unknown as FeedRepository
  return import('./queries').then(({ createFeedQueries }) => createFeedQueries({
    requireUser: vi.fn(async (): Promise<AwsVerifiedUser> => ({ id: viewer, cognitoSub: 'sub', email: null })),
    repository,
    getPreferredAuthorIds: vi.fn(async () => []),
    resolveMediaUrls: vi.fn(async () => urls),
    loadAccessContext: vi.fn(async () => null as never),
    listAdministeredGroupIds: vi.fn(async () => []),
    loadJobShareCards: vi.fn(async () => new Map()),
  }))
}

describe('a failed iPhone video, for everyone but its author', () => {
  it('is left out of the home feed, the organization feed and the profile, keeping the text and other media', async () => {
    const withPhoto = row({ post_media: [...(row().post_media as never[]), { id: 'm2', storage_path: photoPath, mime_type: 'image/webp', alt_text: null, position: 1 }] as never })
    const queries = await queriesFor([withPhoto])
    for (const posts of [
      (await queries.getFeedPage({ limit: 20 })).posts,
      (await queries.getFeedPage({ companyId: '99999999-9999-4999-8999-999999999999', limit: 20 })).posts,
      await queries.getPostsByAuthor(authorId),
    ]) {
      expect(posts).toHaveLength(1)
      expect(posts[0]!.body).toBe('Placeholder text about the video.')
      expect(posts[0]!.mediaItems?.map((item) => item.storagePath)).toEqual([photoPath])
      expect(posts[0]!.media?.storagePath).toBe(photoPath)
    }
  })

  it('is left out of the post page (direct link, search and notifications lead there), signed in and signed out', async () => {
    const queries = await queriesFor([row()])
    const member = await queries.getPostPage(POST, { id: viewerId })
    expect(member.kind).toBe('member')
    expect(member.kind === 'member' && member.post.mediaItems).toEqual([])
    expect(member.kind === 'member' && member.post.body).toBe('Placeholder text about the video.')
    expect((await queries.getPostById(POST))?.mediaItems).toEqual([])
    const visitor = await queries.getPostPage(POST, null)
    expect(visitor.kind === 'public' && visitor.post.mediaItems).toEqual([])
    expect((await queries.getPublicPostsByAuthor(authorId))[0]?.mediaItems).toEqual([])
  })

  it('is left out of a repost that embeds the post', async () => {
    const repost = row({ id: REPOST, post_type: 'repost', body: '', profiles: profile(viewerId), post_media: null, repost_of_post_id: POST } as never)
    const queries = await queriesFor([repost], [row()])
    const [post] = (await queries.getFeedPage({ limit: 20 })).posts
    expect(post?.repostOf?.body).toBe('Placeholder text about the video.')
    expect(post?.repostOf?.mediaItems).toEqual([])
    // The author of the original still sees it, with what to do, when someone reposts it.
    const own = await queriesFor([repost], [row()], authorId)
    expect((await own.getFeedPage({ limit: 20 })).posts[0]?.repostOf?.mediaItems?.[0]).toMatchObject({ storagePath: failedPath, videoConversion: 'failed' })
  })

  it('is left out of the app’s posts (no media, no videoStatus)', () => {
    const post = mapFeedPost(row(), emptyViewer, urls, viewerId)
    const mobile = toMobilePost(post, { videoUrl: () => '/m/f/x/file.mp4', posters: new Map() })
    expect(mobile.media).toEqual([])
    expect(mobile.body).toBe('Placeholder text about the video.')
  })
})

describe('a failed iPhone video, for its author', () => {
  it('still shows, marked failed, everywhere they look (website and app)', async () => {
    const queries = await queriesFor([row()], [], authorId)
    for (const posts of [(await queries.getFeedPage({ limit: 20 })).posts, await queries.getPostsByAuthor(authorId)]) {
      expect(posts[0]?.mediaItems?.[0]).toMatchObject({ storagePath: failedPath, videoConversion: 'failed' })
    }
    const page = await queries.getPostPage(POST, { id: authorId })
    expect(page.kind === 'member' && page.post.mediaItems?.[0]?.videoConversion).toBe('failed')
    const mobile = toMobilePost(mapFeedPost(row(), emptyViewer, urls, authorId), { videoUrl: () => '/m/f/x/file.mp4', posters: new Map() })
    expect(mobile.media[0]).toMatchObject({ kind: 'video', videoStatus: 'failed' })
  })
})

describe('a post with nothing left but its failed video', () => {
  const bare = row({ body: '' })

  it('is hidden from other members and visitors in every list and on its page, and shown to its author', async () => {
    const others = await queriesFor([bare])
    expect((await others.getFeedPage({ limit: 20 })).posts).toEqual([])
    expect(await others.getPostsByAuthor(authorId)).toEqual([])
    expect(await others.getPostById(POST)).toBeNull()
    expect((await others.getPostPage(POST, { id: viewerId })).kind).toBe('missing')
    expect(await others.getPublicPostsByAuthor(authorId)).toEqual([])
    expect((await others.getPostPage(POST, null)).kind).not.toBe('public')

    const author = await queriesFor([bare], [], authorId)
    expect((await author.getFeedPage({ limit: 20 })).posts).toHaveLength(1)
    expect(await author.getPostById(POST)).not.toBeNull()
  })

  it('is not hidden while it has text, a poll or another photo, nor while its video is only being prepared', () => {
    const viewer = (r: FeedPostRow) => mapFeedPost(r, emptyViewer, urls, viewerId)
    expect(emptiedByFailedVideo(bare, viewer(bare), urls)).toBe(true)
    expect(emptiedByFailedVideo(row(), viewer(row()), urls)).toBe(false)
    const preparing = new Map([[failedPath, '/api/feed-media?path=x&conversion=preparing']])
    expect(emptiedByFailedVideo(bare, mapFeedPost(bare, emptyViewer, preparing, viewerId), preparing)).toBe(false)
    expect(emptiedByFailedVideo(bare, mapFeedPost(bare, emptyViewer, urls, authorId), urls)).toBe(false)
  })

  it('cannot exist today: every post that is not a repost must have text (posts_body_check)', () => {
    const sql = readFileSync('infra/aws/database/migrations/0039_feed_sharing_threads_hides.sql', 'utf8')
    expect(sql).toMatch(/post_type <> 'repost'\s+and body = btrim\(body\)\s+and char_length\(body\) between 1 and 5000/)
  })
})

describe('admin views', () => {
  it('read posts and their media with their own queries, so admins still see a failed video', () => {
    const admin = readFileSync('src/features/admin/all-posts/repository.ts', 'utf8')
    expect(admin).toContain('post_media')
    expect(admin).not.toMatch(/feed\/mappers|feed\/queries|emptiedByFailedVideo/)
  })
})

describe('the failed-video notice', () => {
  it('opens the post, says what to do, is important, sits under My posts and reaches the app', async () => {
    const { createNotificationQueries } = await import('@/features/notifications/queries')
    const queries = createNotificationQueries({
      requireUser: vi.fn(async () => ({ id: authorId })),
      repository: {
        listRecent: vi.fn(async () => [{
          id: '33333333-3333-4333-8333-333333333333', actor_id: null, notification_type: 'feed_video_failed', post_id: POST,
          comment_id: null, reaction_type: null, created_at: '2027-01-05T10:31:00.000Z', read_at: null,
        }]),
        countUnread: vi.fn(async () => 1),
        listPostPreviews: vi.fn(async () => [{ post_id: POST, snippet: 'Placeholder text about the video.', media_path: failedPath, media_mime_type: 'video/mp4' }]),
      } as never,
      getProfiles: vi.fn(async () => []),
      resolveMediaUrls: vi.fn(async () => urls),
    })
    const [notice] = await queries.getNotifications(10)
    expect(notice).toMatchObject({
      type: 'feed_video_failed',
      actor: null,
      message: 'Your video couldn’t be prepared. Open the post to post it again.',
      destination: `/posts/${POST}`,
      postUnavailable: false,
    })
    // Nothing to show of a video that failed: the preview is its text only.
    expect(notice?.postPreview).toEqual({ postId: POST, mediaUrl: null, mediaType: null, text: 'Placeholder text about the video.' })
    expect(IMPORTANT_TYPES.has('feed_video_failed')).toBe(true)
    expect(notificationMatchesFilter({ type: 'feed_video_failed' }, 'my_posts')).toBe(true)
    expect(MOBILE_NOTIFICATION_TYPES).toContain('feed_video_failed')
  })
})
