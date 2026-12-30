import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { createFeedQueries } from '@/features/feed/queries'
import { feedCursorSchema } from '@/features/feed/schemas'
import { EMPTY_REACTION_SUMMARY, type FeedAuthor, type FeedCursor, type FeedMedia, type FeedMode, type FeedMention, type FeedOrganization, type FeedOrganizationMention, type FeedPage, type FeedPost, type PostAudience, type FeedRepostSource, type ReactionSummary } from '@/features/feed/types'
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
 *
 * GET /hashtags/:tag/posts[?next=<token>] is the website's hashtag page (/hashtags/[tag]): every post carrying the tag
 * that the viewer may see, newest first, in the same page shape. The tag is given without '#', in any case.
 *
 * Media URLs need no cookies (the app has none):
 * - photos: the signed media-CDN size the website shows (unchanged);
 * - videos: the signed media-CDN copy of the file (`/m/f/...?<signature>`, relative to the site), never the website's
 *   cookie-checked /api/feed-media route; `posterUrl` is the poster frame the website's player shows (stored next to
 *   the video as `<video>.poster.jpg`), as a signed storage URL, or null when the video has none. A video the CDN
 *   cannot sign (not configured) is left out, as any media without a URL is;
 * - documents (PDFs, batch 6): a signed storage URL for the file, hour-stable like the posters, never the website's
 *   cookie-checked /api/feed-media route (the app has no cookie, so that route refuses members-only posts). A document
 *   that cannot be signed is left out.
 * URLs are only made for posts the website's feed code already returned for this viewer.
 *
 * `editedAt` is always null: posts carry no edit time (updated_at also moves on counter and moderation updates), and
 * the website shows no "Edited" on posts. The field stays so the app can show one if a real edit time is added.
 */
/**
 * `currentOrganization`: the member's current organisation as they typed it on their profile, the text the website's
 * post card shows under the name ("rank · organisation"), or null.
 */
export type MobileAuthor = {
  id: string
  slug: string
  fullName: string
  avatarUrl: string | null
  headline: string | null
  rank: string | null
  currentOrganization: string | null
}
export type MobileMedia = {
  /** Batch 6: the photo's id, which its `photoTags` name (`mediaId`); null on old posts. */
  id: string | null
  kind: 'image' | 'video' | 'document'
  url: string
  mimeType: string
  altText: string | null
  fileName: string | null
  /** Videos: the poster frame to show before playing, or null. Always null for photos and documents. */
  posterUrl: string | null
  /**
   * 25 Dec: documents (PDFs): the page count saved with the post (post_media.page_count, already read with the post),
   * as the website's "{title} · {n} pages"; null when none was saved. Always null for photos and videos.
   */
  pageCount: number | null
  /**
   * Dec 2026, iPhone videos (only while FEED_VIDEO_CONVERSION_ENABLED is on): 'preparing' while the video is being
   * converted (show "This video is being prepared"; `url` does not play yet), 'failed' when it could not be (the
   * author should delete the post and post the video again, or post an MP4 or WebM). Absent for every other video.
   */
  videoStatus?: 'preparing' | 'failed'
}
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
  /** Members tagged with "@" in the body: the app turns "@<fullName>" into a link to their profile, as the website does. */
  mentions: MobileMention[]
  /** Organization pages tagged with "@" in the body ("@<name>"). */
  organizationMentions: MobileOrganizationMention[]
  /**
   * Batch 6: people tagged in the photos, as the website shows them ("with <name> and 2 others", and on each photo):
   * `mediaId` is the photo's `id` in `media`. Removing one: DELETE /posts/:id/photo-tags/:mediaId (photo-tags.ts).
   */
  photoTags: MobilePhotoTag[]
}
export type MobilePhotoTag = { mediaId: string; profileId: string; slug: string; fullName: string; avatarUrl: string | null }
export type MobileMention = { slug: string; fullName: string }
export type MobileOrganizationMention = { slug: string; name: string }
export type MobilePost = MobilePostCore & {
  /**
   * C4: who can see the post, as the website's icon by the time: 'anyone' (the globe: it opens from a shared link
   * without an account) or 'members' (Sea N Shore members only). The website shows no icon on community posts.
   */
  audience: PostAudience
  repostOf: MobilePostCore | null
  /** `byReaction`: how many of each reaction (like, support, respect, on_point), for the icons by the count. */
  counts: { reactions: number; comments: number; byReaction: ReactionSummary }
  /**
   * The post menu (as the website's): `canEdit` / `canDelete` show Edit and Delete (the author, or an admin of the
   * organization it was published as); `followsAuthor` shows Unfollow, null when the website does not say.
   */
  viewer: { reaction: string | null; saved: boolean; owns: boolean; canEdit: boolean; canDelete: boolean; followsAuthor: boolean | null }
  /** "Why am I seeing this?" lines on "Top for you". */
  reasons: string[]
  job: { jobId: string; title: string; companyName: string; location: string | null; open: boolean } | null
}
export type MobileFeedPage = { posts: MobilePost[]; next: string | null; caughtUp: boolean }
/**
 * GET /feed pages also say which feed this is, as the website's "Top for you · Recent" switch shows it:
 * - `mode`: 'top' or 'recent', the member's saved choice (POST /feed/mode changes it; 'top' until they choose);
 * - `modeSwitch`: whether the website shows the switch at all. While the ranked feed is switched off for the member
 *   the website shows a plain newest-first feed with no switch: those pages say `mode: 'recent', modeSwitch: false`.
 * Every page of one visit says the same (the `next` token carries the mode it was opened in).
 */
export type MobileHomeFeedPage = MobileFeedPage & { mode: FeedMode; modeSwitch: boolean }

type FeedQueries = Pick<ReturnType<typeof createFeedQueries>, 'getHomeFeed' | 'getTopFeedPage' | 'getRecentFeedPage' | 'getFeedPage' | 'getPostsByAuthor' | 'getPostById'>
type ProfileQueries = Pick<ReturnType<typeof createAwsProfileQueries>, 'getAwsPublicProfileBySlug'>

/**
 * How video URLs are made (production: features/mobile-api/production-feed.ts). `videoUrl` is the signed media-CDN
 * URL of a stored video, or null when the CDN cannot sign it; `posterUrls` maps video storage paths to their poster's
 * signed URL, leaving out videos with no poster.
 */
export type MobileVideoUrls = {
  videoUrl: (storagePath: string, mimeType: string) => string | null
  posterUrls: (videoStoragePaths: string[]) => Promise<Map<string, string>>
  /** Batch 6: signed URLs for these PDF storage paths, leaving out any that cannot be signed. */
  documentUrls?: (documentStoragePaths: string[]) => Promise<Map<string, string>>
}

/**
 * What toMobilePost needs to show videos and documents: video URLs, and the posters and document URLs already looked
 * up. Without `documents` a document keeps the website's URL (used only where no document is signed).
 */
export type MobileMediaContext = { videoUrl: MobileVideoUrls['videoUrl']; posters: ReadonlyMap<string, string>; documents?: ReadonlyMap<string, string> }

const NO_VIDEOS: MobileMediaContext = { videoUrl: () => null, posters: new Map() }

export function toMobileAuthor(value: FeedAuthor): MobileAuthor {
  return {
    id: value.id,
    slug: value.slug,
    fullName: value.fullName,
    avatarUrl: value.avatarUrl ?? null,
    headline: value.headline,
    rank: value.rank,
    currentOrganization: value.currentCompany ?? null,
  }
}

function mediaKind(mimeType: string): MobileMedia['kind'] {
  if (mimeType.startsWith('image/')) return 'image'
  if (mimeType.startsWith('video/')) return 'video'
  return 'document'
}

function mediaList(items: FeedMedia[] | undefined, single: FeedMedia | null): FeedMedia[] {
  return items?.length ? items : single ? [single] : []
}

/**
 * Only media the server could sign: an item without a URL is left out rather than shown broken. Videos use the
 * media CDN's signed copy (the website's URL for them is its cookie-checked /api/feed-media route).
 */
function media(items: FeedMedia[] | undefined, single: FeedMedia | null, context: MobileMediaContext): MobileMedia[] {
  return mediaList(items, single).flatMap((item): MobileMedia[] => {
    const kind = mediaKind(item.mimeType)
    const url = kind === 'video'
      ? context.videoUrl(item.storagePath, item.mimeType)
      : kind === 'document' && context.documents ? context.documents.get(item.storagePath) ?? null : item.signedUrl
    if (!url) return []
    const posterUrl = kind === 'video' ? context.posters.get(item.storagePath) ?? null : null
    const pageCount = kind === 'document' && typeof item.pageCount === 'number' && Number.isFinite(item.pageCount) && item.pageCount > 0 ? item.pageCount : null
    const videoStatus = kind === 'video' && item.videoConversion ? { videoStatus: item.videoConversion } : {}
    return [{ id: item.id ?? null, kind, url, mimeType: item.mimeType, altText: item.altText, fileName: item.fileName ?? null, posterUrl, pageCount, ...videoStatus }]
  })
}

/**
 * Storage paths of the videos in these posts (reposted originals included) that the app will be sent, to look up
 * their posters: only those with a video URL.
 */
export function videoStoragePaths(posts: FeedPost[], videoUrl: MobileVideoUrls['videoUrl']): string[] {
  const paths = posts.flatMap((post) => [
    ...mediaList(post.mediaItems, post.media),
    ...(post.repostOf ? mediaList(post.repostOf.mediaItems, post.repostOf.media) : []),
  ].filter((item) => mediaKind(item.mimeType) === 'video' && videoUrl(item.storagePath, item.mimeType)).map((item) => item.storagePath))
  return [...new Set(paths)]
}

/** Storage paths of the documents in these posts (reposted originals included), to sign for the app. */
export function documentStoragePaths(posts: FeedPost[]): string[] {
  const paths = posts.flatMap((post) => [
    ...mediaList(post.mediaItems, post.media),
    ...(post.repostOf ? mediaList(post.repostOf.mediaItems, post.repostOf.media) : []),
  ].filter((item) => mediaKind(item.mimeType) === 'document').map((item) => item.storagePath))
  return [...new Set(paths)]
}

/** The posts in the app's shape, with video URLs, posters and document URLs (one lookup of each per page). */
export async function toMobilePosts(posts: FeedPost[], videos: MobileVideoUrls): Promise<MobilePost[]> {
  const paths = videoStoragePaths(posts, videos.videoUrl)
  const documentPaths = videos.documentUrls ? documentStoragePaths(posts) : []
  const [posters, documents] = await Promise.all([
    paths.length ? videos.posterUrls(paths) : new Map<string, string>(),
    videos.documentUrls ? (documentPaths.length ? videos.documentUrls(documentPaths) : new Map<string, string>()) : undefined,
  ])
  const context: MobileMediaContext = { videoUrl: videos.videoUrl, posters, ...(documents ? { documents } : {}) }
  return posts.map((post) => toMobilePost(post, context))
}

function core(post: FeedPost | FeedRepostSource, context: MobileMediaContext): MobilePostCore {
  return {
    id: post.id,
    createdAt: post.createdAt,
    // Posts have no edit time: updated_at moves on unrelated updates, and the website shows no "Edited" on posts.
    editedAt: null,
    body: post.body,
    author: toMobileAuthor(post.author),
    organization: post.organization ? { slug: post.organization.slug, name: post.organization.name, logoUrl: post.organization.logoUrl } : null,
    group: post.group ? { slug: post.group.slug, name: post.group.name } : null,
    media: media(post.mediaItems, post.media, context),
    poll: post.poll ? {
      options: [...post.poll.options].sort((a, b) => a.position - b.position).map((option) => ({ id: option.id, label: option.label, votes: option.voteCount })),
      totalVotes: post.poll.totalVotes,
      viewerOptionId: post.poll.viewerOptionId,
    } : null,
    mentions: toMobileMentions(post.mentions),
    organizationMentions: toMobileOrganizationMentions(post.organizationMentions),
    photoTags: (post.photoTags ?? []).map((tag) => ({
      mediaId: tag.mediaId, profileId: tag.profileId, slug: tag.slug, fullName: tag.fullName, avatarUrl: tag.avatarUrl ?? null,
    })),
  }
}

export function toMobileMentions(mentions: FeedMention[] | undefined): MobileMention[] {
  return (mentions ?? []).map((mention) => ({ slug: mention.slug, fullName: mention.fullName }))
}

export function toMobileOrganizationMentions(mentions: FeedOrganizationMention[] | undefined): MobileOrganizationMention[] {
  return (mentions ?? []).map((mention) => ({ slug: mention.slug, name: mention.name }))
}

/**
 * C4: who posted for an organization. The website names the person ("Organization · Posted by <name>") only to
 * people who may edit or delete the post, and to the poster ("Posted by you"); everyone else sees only the
 * organization. Old app builds read `author` on every post, so it is never null: for everyone else it carries the
 * organization (its name, slug and logo, with no headline, rank or organization line; `id` is the organization's
 * slug, as the app's answers never carry an organization's internal id). The original inside a repost carries no
 * viewer rights in the answer, so it always carries the organization.
 */
export function organizationAsAuthor(organization: FeedOrganization): MobileAuthor {
  return {
    id: organization.slug,
    slug: organization.slug,
    fullName: organization.name,
    avatarUrl: organization.logoUrl,
    headline: null,
    rank: null,
    currentOrganization: null,
  }
}

function withPublicAuthor(post: MobilePostCore, organization: FeedOrganization | null | undefined): MobilePostCore {
  return organization ? { ...post, author: organizationAsAuthor(organization) } : post
}

export function toMobilePost(post: FeedPost, context: MobileMediaContext = NO_VIDEOS): MobilePost {
  const owns = post.viewerOwns ?? false
  const canEdit = post.viewerCanEdit ?? post.viewerOwns ?? false
  const canDelete = post.viewerCanDelete ?? post.viewerOwns ?? false
  const own = core(post, context)
  return {
    ...(owns || canEdit || canDelete ? own : withPublicAuthor(own, post.organization)),
    audience: post.audience ?? 'members',
    repostOf: post.repostOf ? withPublicAuthor(core(post.repostOf, context), post.repostOf.organization) : null,
    counts: {
      reactions: post.reactionCount ?? post.likeCount,
      comments: post.commentCount,
      byReaction: post.reactionSummary ? { ...post.reactionSummary } : { ...EMPTY_REACTION_SUMMARY, like: post.likeCount },
    },
    viewer: {
      reaction: post.viewerReaction ?? (post.viewerLiked ? 'like' : null),
      saved: post.viewerSaved,
      owns,
      // The website's menu: Edit and Delete default to the author when the post does not say.
      canEdit,
      canDelete,
      followsAuthor: post.viewerFollowsAuthor ?? null,
    },
    reasons: post.rank?.reasons ?? [],
    job: post.jobShare ? { ...post.jobShare } : null,
  }
}

const POST_ID = z.string().uuid()
const POST_UNAVAILABLE = 'This post isn’t available.'

const nextToken = z.discriminatedUnion('mode', [
  z.object({ mode: z.enum(['v1', 'recent', 'hashtag', 'organization']), cursor: feedCursorSchema }),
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

/** The switch as the website shows it for a page of this kind (see MobileHomeFeedPage). */
function homePage(mode: 'v1' | FeedMode, page: MobileFeedPage): MobileHomeFeedPage {
  return mode === 'v1' ? { ...page, mode: 'recent', modeSwitch: false } : { ...page, mode, modeSwitch: true }
}

async function toPage(mode: NextToken['mode'], page: FeedPage, videos: MobileVideoUrls): Promise<MobileFeedPage> {
  const posts = await toMobilePosts(page.posts, videos)
  if (mode === 'top') {
    const top = page.top
    const next = top && top.nextPosition !== null && !top.caughtUp ? encodeNext({ mode: 'top', sessionId: top.sessionId, position: top.nextPosition }) : null
    return { posts, next, caughtUp: top?.caughtUp ?? next === null }
  }
  return { posts, next: page.nextCursor ? encodeNext({ mode, cursor: page.nextCursor }) : null, caughtUp: !page.nextCursor }
}

const HASHTAG_UNAVAILABLE = 'This hashtag isn’t available.'

export function createMobileFeed(dependencies: {
  feedQueriesFor: (user: AwsVerifiedUser) => FeedQueries
  profileQueriesFor: (user: AwsVerifiedUser) => ProfileQueries
  videos: MobileVideoUrls
  /** The website's /hashtags/[tag] rule: the normalised tag, or null when it is not one (features/hashtags). */
  hashtagFromParam: (raw: string) => string | null
  /** An organisation's id by its page slug, or null (closed or unknown): features/organizations/workspace-repository. */
  organizationIdForSlug?: (slug: string) => Promise<string | null>
}) {
  const { videos } = dependencies
  return {
    /** GET /api/mobile/v1/feed[?next=<token>]: the member's home feed, in the mode they chose (MobileHomeFeedPage). */
    async home(user: AwsVerifiedUser, request: Request) {
      const queries = dependencies.feedQueriesFor(user)
      const nextParam = new URL(request.url).searchParams.get('next')
      if (nextParam !== null) {
        const token = decodeNext(nextParam)
        if (!token || token.mode === 'hashtag' || token.mode === 'organization') return mobileError(400, 'invalid_request', 'This page of the feed has expired. Pull to refresh.')
        if (token.mode === 'top') return mobileJson(homePage('top', await toPage('top', await queries.getTopFeedPage({ sessionId: token.sessionId, position: token.position }), videos)))
        const page = token.mode === 'recent'
          ? await queries.getRecentFeedPage({ cursor: token.cursor })
          : await queries.getFeedPage({ cursor: token.cursor })
        return mobileJson(homePage(token.mode, await toPage(token.mode, page, videos)))
      }
      const home = await queries.getHomeFeed({})
      // "Top for you": the website's page loads its first page separately too.
      if (home.mode === 'top') return mobileJson(homePage('top', await toPage('top', await queries.getTopFeedPage({}), videos)))
      return mobileJson(homePage(home.mode, await toPage(home.mode, home.page, videos)))
    },

    /**
     * GET /api/mobile/v1/hashtags/:tag/posts[?next=<token>]: the website's hashtag page, newest first, 12 at a time,
     * read with the website's feed query for the tag (every visibility, block and group rule applies).
     */
    async hashtagPosts(user: AwsVerifiedUser, rawTag: string, request: Request) {
      const tag = rawTag.length <= 200 ? dependencies.hashtagFromParam(rawTag) : null
      if (!tag) return mobileError(404, 'not_found', HASHTAG_UNAVAILABLE)
      const nextParam = new URL(request.url).searchParams.get('next')
      let cursor: FeedCursor | undefined
      if (nextParam !== null) {
        const token = decodeNext(nextParam)
        if (!token || token.mode !== 'hashtag') return mobileError(400, 'invalid_request', 'This page of posts has expired. Pull to refresh.')
        cursor = token.cursor
      }
      const page = await dependencies.feedQueriesFor(user).getFeedPage({ hashtag: tag, ...(cursor ? { cursor } : {}) })
      return mobileJson(await toPage('hashtag', page, videos))
    },

    /**
     * GET /api/mobile/v1/organizations/:slug/posts[?next=<token>]: the organisation page's Posts tab, newest first, read
     * with the website's feed query for the organisation (every visibility and block rule applies).
     */
    async organizationPosts(user: AwsVerifiedUser, slug: string, request: Request) {
      const companyId = slug && slug.length <= 200 && dependencies.organizationIdForSlug ? await dependencies.organizationIdForSlug(slug) : null
      if (!companyId) return mobileError(404, 'not_found', 'This organisation isn’t available.')
      const nextParam = new URL(request.url).searchParams.get('next')
      let cursor: FeedCursor | undefined
      if (nextParam !== null) {
        const token = decodeNext(nextParam)
        if (!token || token.mode !== 'organization') return mobileError(400, 'invalid_request', 'This page of posts has expired. Pull to refresh.')
        cursor = token.cursor
      }
      const page = await dependencies.feedQueriesFor(user).getFeedPage({ companyId, ...(cursor ? { cursor } : {}) })
      return mobileJson(await toPage('organization', page, videos))
    },

    /**
     * GET /api/mobile/v1/posts/:id: one post as the website's post page shows it to this viewer (blocks, private groups,
     * deleted posts: not found), for a notification or a shared link.
     */
    async post(user: AwsVerifiedUser, postId: string) {
      if (!POST_ID.safeParse(postId).success) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      const post = await dependencies.feedQueriesFor(user).getPostById(postId)
      if (!post) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      const [mobile] = await toMobilePosts([post], videos)
      return mobile ? mobileJson({ post: mobile }) : mobileError(404, 'not_found', POST_UNAVAILABLE)
    },

    /** GET /api/mobile/v1/profiles/:slug/posts: the member's own posts as the viewer may see them (the latest 30). */
    async authorPosts(user: AwsVerifiedUser, slug: string) {
      if (!slug || slug.length > 100) return mobileError(404, 'not_found', 'This profile isn’t available.')
      const profile = await dependencies.profileQueriesFor(user).getAwsPublicProfileBySlug(slug)
      if (!profile) return mobileError(404, 'not_found', 'This profile isn’t available.')
      const posts = await dependencies.feedQueriesFor(user).getPostsByAuthor(profile.id)
      return mobileJson({ posts: await toMobilePosts(posts, videos) })
    },
  }
}
