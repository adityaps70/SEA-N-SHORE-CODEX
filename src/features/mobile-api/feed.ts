import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { createFeedQueries } from '@/features/feed/queries'
import { feedCursorSchema } from '@/features/feed/schemas'
import type { FeedAuthor, FeedMedia, FeedPage, FeedPost, FeedRepostSource } from '@/features/feed/types'
import type { createAwsProfileQueries } from '@/features/profiles/aws-queries'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1): the home feed and a member's posts, read with the website's own feed code
 * (features/feed/queries) for the member behind the bearer token, so every visibility, block, mute, hidden-post and
 * moderation rule is the website's. Only the fields listed here leave the server.
 *
 * Paging: GET /feed returns `next`, an opaque token; GET /feed?next=<token> returns the following page. The token
 * holds the website's own cursor (newest-first: created time and id; "Top for you": snapshot session and position),
 * so the app never needs to know which mode the member's feed is in.
 */
export type MobileAuthor = { id: string; slug: string; fullName: string; avatarUrl: string | null; headline: string | null; rank: string | null }
export type MobileMedia = { kind: 'image' | 'video' | 'document'; url: string; mimeType: string; altText: string | null; fileName: string | null }
export type MobilePostCore = {
  id: string
  createdAt: string
  editedAt: string | null
  body: string
  author: MobileAuthor
  /** Published as an organization: show this instead of the person. */
  organization: { slug: string; name: string; logoUrl: string | null } | null
  /** The community group it was posted in. */
  group: { slug: string; name: string } | null
  media: MobileMedia[]
  poll: { options: { id: string; label: string; votes: number }[]; totalVotes: number; viewerOptionId: string | null } | null
}
export type MobilePost = MobilePostCore & {
  repostOf: MobilePostCore | null
  counts: { reactions: number; comments: number }
  viewer: { reaction: string | null; saved: boolean; owns: boolean }
  /** "Why am I seeing this?" lines on "Top for you". */
  reasons: string[]
  job: { jobId: string; title: string; companyName: string; location: string | null; open: boolean } | null
}
export type MobileFeedPage = { posts: MobilePost[]; next: string | null; caughtUp: boolean }

type FeedQueries = Pick<ReturnType<typeof createFeedQueries>, 'getHomeFeed' | 'getTopFeedPage' | 'getRecentFeedPage' | 'getFeedPage' | 'getPostsByAuthor'>
type ProfileQueries = Pick<ReturnType<typeof createAwsProfileQueries>, 'getAwsPublicProfileBySlug'>

function author(value: FeedAuthor): MobileAuthor {
  return { id: value.id, slug: value.slug, fullName: value.fullName, avatarUrl: value.avatarUrl ?? null, headline: value.headline, rank: value.rank }
}

function mediaKind(mimeType: string): MobileMedia['kind'] {
  if (mimeType.startsWith('image/')) return 'image'
  if (mimeType.startsWith('video/')) return 'video'
  return 'document'
}

/** Only media the server could sign: an item without a URL is left out rather than shown broken. */
function media(items: FeedMedia[] | undefined, single: FeedMedia | null): MobileMedia[] {
  const list = items?.length ? items : single ? [single] : []
  return list.flatMap((item) => item.signedUrl
    ? [{ kind: mediaKind(item.mimeType), url: item.signedUrl, mimeType: item.mimeType, altText: item.altText, fileName: item.fileName ?? null }]
    : [])
}

function core(post: FeedPost | FeedRepostSource): MobilePostCore {
  return {
    id: post.id,
    createdAt: post.createdAt,
    editedAt: post.updatedAt && post.updatedAt !== post.createdAt ? post.updatedAt : null,
    body: post.body,
    author: author(post.author),
    organization: post.organization ? { slug: post.organization.slug, name: post.organization.name, logoUrl: post.organization.logoUrl } : null,
    group: post.group ? { slug: post.group.slug, name: post.group.name } : null,
    media: media(post.mediaItems, post.media),
    poll: post.poll ? {
      options: [...post.poll.options].sort((a, b) => a.position - b.position).map((option) => ({ id: option.id, label: option.label, votes: option.voteCount })),
      totalVotes: post.poll.totalVotes,
      viewerOptionId: post.poll.viewerOptionId,
    } : null,
  }
}

export function toMobilePost(post: FeedPost): MobilePost {
  return {
    ...core(post),
    repostOf: post.repostOf ? core(post.repostOf) : null,
    counts: { reactions: post.reactionCount ?? post.likeCount, comments: post.commentCount },
    viewer: { reaction: post.viewerReaction ?? (post.viewerLiked ? 'like' : null), saved: post.viewerSaved, owns: post.viewerOwns ?? false },
    reasons: post.rank?.reasons ?? [],
    job: post.jobShare ? { ...post.jobShare } : null,
  }
}

const nextToken = z.discriminatedUnion('mode', [
  z.object({ mode: z.enum(['v1', 'recent']), cursor: feedCursorSchema }),
  z.object({ mode: z.literal('top'), sessionId: z.string().min(1).max(100), position: z.number().int().min(0).max(100_000) }),
])
type NextToken = z.infer<typeof nextToken>

export function encodeNext(token: NextToken) {
  return Buffer.from(JSON.stringify(token)).toString('base64url')
}

export function decodeNext(value: string): NextToken | null {
  if (value.length > 400) return null
  try {
    const parsed = nextToken.safeParse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function toPage(mode: 'v1' | 'recent' | 'top', page: FeedPage): MobileFeedPage {
  const posts = page.posts.map(toMobilePost)
  if (mode === 'top') {
    const top = page.top
    const next = top && top.nextPosition !== null && !top.caughtUp ? encodeNext({ mode: 'top', sessionId: top.sessionId, position: top.nextPosition }) : null
    return { posts, next, caughtUp: top?.caughtUp ?? next === null }
  }
  return { posts, next: page.nextCursor ? encodeNext({ mode, cursor: page.nextCursor }) : null, caughtUp: !page.nextCursor }
}

export function createMobileFeed(dependencies: {
  feedQueriesFor: (user: AwsVerifiedUser) => FeedQueries
  profileQueriesFor: (user: AwsVerifiedUser) => ProfileQueries
}) {
  return {
    /** GET /api/mobile/v1/feed[?next=<token>]: the member's home feed, in the mode they chose on the website. */
    async home(user: AwsVerifiedUser, request: Request) {
      const queries = dependencies.feedQueriesFor(user)
      const nextParam = new URL(request.url).searchParams.get('next')
      if (nextParam !== null) {
        const token = decodeNext(nextParam)
        if (!token) return mobileError(400, 'invalid_request', 'This page of the feed has expired. Pull to refresh.')
        if (token.mode === 'top') return mobileJson(toPage('top', await queries.getTopFeedPage({ sessionId: token.sessionId, position: token.position })))
        const page = token.mode === 'recent'
          ? await queries.getRecentFeedPage({ cursor: token.cursor })
          : await queries.getFeedPage({ cursor: token.cursor })
        return mobileJson(toPage(token.mode, page))
      }
      const home = await queries.getHomeFeed({})
      // "Top for you": the website's page loads its first page separately too.
      if (home.mode === 'top') return mobileJson(toPage('top', await queries.getTopFeedPage({})))
      return mobileJson(toPage(home.mode, home.page))
    },

    /** GET /api/mobile/v1/profiles/:slug/posts: the member's own posts as the viewer may see them (the latest 30). */
    async authorPosts(user: AwsVerifiedUser, slug: string) {
      if (!slug || slug.length > 100) return mobileError(404, 'not_found', 'This profile isn’t available.')
      const profile = await dependencies.profileQueriesFor(user).getAwsPublicProfileBySlug(slug)
      if (!profile) return mobileError(404, 'not_found', 'This profile isn’t available.')
      const posts = await dependencies.feedQueriesFor(user).getPostsByAuthor(profile.id)
      return mobileJson({ posts: posts.map(toMobilePost) })
    },
  }
}
