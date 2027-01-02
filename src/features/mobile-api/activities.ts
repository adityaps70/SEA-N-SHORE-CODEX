import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { createFeedQueries } from '@/features/feed/queries'
import { feedCursorSchema } from '@/features/feed/schemas'
import { POST_CATEGORY_LABELS, type FeedCursor, type HiddenPost } from '@/features/feed/types'
import { organizationAsAuthor, toMobilePosts, type MobileAuthor, type MobilePost, type MobileVideoUrls } from './feed'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1), parity part D: My Activities (app/(app)/activities/page.tsx), read with the website's own feed
 * queries for the member behind the bearer token (feedQueriesFor(user)), so every visibility, block and moderation rule
 * is the website's.
 *
 * GET /activities?tab=posts|comments|hidden|deleted[&next=<token>]   (no tab: posts, as on the website)
 *   posts     the member's own posts (organization and community posts included), newest first, 20 a page
 *             → { tab: 'posts', posts: MobilePost[], next: string | null }
 *   comments  posts the member commented on, by their latest comment, 20 a page, with the member's own comments on each
 *             → { tab: 'comments', items: [{ post: MobilePost, comments: [{ id, body, createdAt }] }], next: string | null }
 *   hidden    posts the member hid, newest hide first, 50 at most, no paging
 *             → { tab: 'hidden', posts: [{ id, body, isRepost, createdAt, hiddenAt, author: MobileAuthor,
 *                 organization: { slug, name, logoUrl } | null, thumbnail: { url, kind: 'image' | 'video' } | null }], next: null }
 *             On an organization post `author` carries the organization (as the website's card shows it, and as C4 does
 *             for feed posts). `thumbnail.url` is always a picture: a photo's signed media-CDN size, or a video's poster
 *             frame (a signed storage URL); never the website's cookie-checked /api/feed-media route, which the app
 *             can't open. Without either there is no thumbnail.
 *   deleted   posts the member deleted themself whose 30 days have not run out, all of them, no paging
 *             → { tab: 'deleted', posts: [{ id, category, categoryLabel, body, deletedAt, recoverableUntil }], next: null }
 *
 * Unhide is POST /posts/:id/hide { hidden: false }; restore is POST /posts/:id/restore. Jobs applied, events and learning
 * are GET /jobs/applications, GET /events/my (with `hosting`) and GET /learn/courses (myCourses).
 *
 * Errors: 400 "Choose posts, comments, hidden or deleted." (another tab), 400 "The next page request was invalid." (a
 * `next` from another list, or on a tab without pages: reload from the first page), 403 onboarding_required (no
 * professional profile yet: the website sends the member to onboarding). Never 401 for these.
 */
type FeedQueries = Pick<ReturnType<typeof createFeedQueries>, 'getMyActivityPosts' | 'getMyCommentActivity' | 'getMyHiddenPosts' | 'getMyRecentlyDeletedPosts'>

export type MobileActivitiesDependencies = {
  feedQueriesFor: (user: AwsVerifiedUser) => FeedQueries
  videos: MobileVideoUrls
  /** Whether the member has a professional profile (the website's page redirects to onboarding without one). */
  hasProfile: (user: AwsVerifiedUser) => Promise<boolean>
}

export const ACTIVITY_TABS = ['posts', 'comments', 'hidden', 'deleted'] as const
export type ActivityTab = (typeof ACTIVITY_TABS)[number]

export type MobileHiddenPost = {
  id: string
  body: string
  isRepost: boolean
  createdAt: string
  hiddenAt: string
  author: MobileAuthor
  organization: { slug: string; name: string; logoUrl: string | null } | null
  thumbnail: { url: string; kind: 'image' | 'video' } | null
}

export type MobileRecentlyDeletedPost = {
  id: string
  category: string
  /** The website's label for the category (POST_CATEGORY_LABELS). */
  categoryLabel: string
  body: string
  deletedAt: string
  /** When the post is removed for good (the website's "Recoverable until"). */
  recoverableUntil: string
}

const CHOOSE_TAB = 'Choose posts, comments, hidden or deleted.'
/** The website's words when a "Load more" cursor is refused (features/feed/actions.ts loadMyActivityPostsPage). */
const INVALID_NEXT = 'The next page request was invalid.'
const NEEDS_PROFILE = 'Finish setting up your profile to see your activity.'

const nextToken = z.object({ list: z.enum(['activity_posts', 'activity_comments']), cursor: feedCursorSchema }).strict()
type NextToken = z.infer<typeof nextToken>

/** Opaque, like the feed's tokens (feed.ts encodeNext): the website's own keyset cursor and the list it belongs to. */
export function encodeActivityNext(token: NextToken) {
  return Buffer.from(JSON.stringify(token)).toString('base64url')
}

export function decodeActivityNext(value: string): NextToken | null {
  if (value.length > 400) return null
  try {
    const parsed = nextToken.safeParse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** The website's URL for post media it can't put on the CDN (features/feed/media.ts): cookie-checked, so not for the app. */
const FIRST_PARTY_MEDIA = '/api/feed-media/'

function firstPartyMediaPath(url: string): string | null {
  if (!url.startsWith(FIRST_PARTY_MEDIA)) return null
  try {
    return url.slice(FIRST_PARTY_MEDIA.length).split('/').map((segment) => decodeURIComponent(segment)).join('/')
  } catch {
    return null
  }
}

/** Storage paths of hidden videos, to look up their posters (one lookup per list). */
function hiddenVideoPaths(posts: HiddenPost[]): string[] {
  return [...new Set(posts.flatMap((post) => {
    if (!post.thumbnail?.mimeType.startsWith('video/')) return []
    const path = firstPartyMediaPath(post.thumbnail.url)
    return path ? [path] : []
  }))]
}

function hiddenThumbnail(thumbnail: HiddenPost['thumbnail'], posters: ReadonlyMap<string, string>): MobileHiddenPost['thumbnail'] {
  if (!thumbnail) return null
  if (thumbnail.mimeType.startsWith('video/')) {
    const path = firstPartyMediaPath(thumbnail.url)
    const poster = path ? posters.get(path) : undefined
    return poster ? { url: poster, kind: 'video' } : null
  }
  // A photo: its signed CDN size, unless the CDN is not configured and only the cookie-checked route is left.
  return thumbnail.url.startsWith(FIRST_PARTY_MEDIA) ? null : { url: thumbnail.url, kind: 'image' }
}

export function toMobileHiddenPost(post: HiddenPost, posters: ReadonlyMap<string, string>): MobileHiddenPost {
  const organization = post.organization
  return {
    id: post.id,
    body: post.body,
    isRepost: post.isRepost,
    createdAt: post.createdAt,
    hiddenAt: post.hiddenAt,
    author: organization ? organizationAsAuthor(organization) : {
      id: post.author.id,
      slug: post.author.slug,
      fullName: post.author.fullName,
      avatarUrl: post.author.avatarUrl ?? null,
      headline: null,
      rank: null,
      currentOrganization: null,
      // Hidden posts list only names the author; no badge there.
      foundingMember: false,
    },
    organization: organization ? { slug: organization.slug, name: organization.name, logoUrl: organization.logoUrl } : null,
    thumbnail: hiddenThumbnail(post.thumbnail, posters),
  }
}

export function createMobileActivities(deps: MobileActivitiesDependencies) {
  async function hiddenPosts(posts: HiddenPost[]): Promise<MobileHiddenPost[]> {
    const paths = hiddenVideoPaths(posts)
    const posters = paths.length ? await deps.videos.posterUrls(paths) : new Map<string, string>()
    return posts.map((post) => toMobileHiddenPost(post, posters))
  }

  return {
    /** GET /api/mobile/v1/activities */
    async list(user: AwsVerifiedUser, request: Request) {
      const params = new URL(request.url).searchParams
      const rawTab = params.get('tab')
      const tab = rawTab === null ? 'posts' : ACTIVITY_TABS.find((item) => item === rawTab)
      if (!tab) return mobileError(400, 'invalid_request', CHOOSE_TAB)
      const nextParam = params.get('next')
      let cursor: FeedCursor | undefined
      if (nextParam !== null) {
        const token = decodeActivityNext(nextParam)
        const expected = tab === 'posts' ? 'activity_posts' : tab === 'comments' ? 'activity_comments' : null
        if (!token || token.list !== expected) return mobileError(400, 'invalid_request', INVALID_NEXT)
        cursor = token.cursor
      }
      if (!await deps.hasProfile(user)) return mobileError(403, 'onboarding_required', NEEDS_PROFILE)

      const queries = deps.feedQueriesFor(user)
      if (tab === 'posts') {
        const page = await queries.getMyActivityPosts(cursor)
        const posts: MobilePost[] = await toMobilePosts(page.entries.map((entry) => entry.item), deps.videos)
        return mobileJson({ tab, posts, next: page.nextCursor ? encodeActivityNext({ list: 'activity_posts', cursor: page.nextCursor }) : null })
      }
      if (tab === 'comments') {
        const page = await queries.getMyCommentActivity(cursor)
        const posts = await toMobilePosts(page.entries.map((entry) => entry.item.post), deps.videos)
        return mobileJson({
          tab,
          items: page.entries.map((entry, index) => ({
            post: posts[index]!,
            comments: entry.item.viewerComments.map((comment) => ({ id: comment.id, body: comment.body, createdAt: comment.createdAt })),
          })),
          next: page.nextCursor ? encodeActivityNext({ list: 'activity_comments', cursor: page.nextCursor }) : null,
        })
      }
      if (tab === 'hidden') {
        return mobileJson({ tab, posts: await hiddenPosts(await queries.getMyHiddenPosts()), next: null })
      }
      const deleted = await queries.getMyRecentlyDeletedPosts()
      return mobileJson({
        tab,
        posts: deleted.map((post): MobileRecentlyDeletedPost => ({
          id: post.id,
          category: post.category,
          categoryLabel: POST_CATEGORY_LABELS[post.category] ?? post.category,
          body: post.body,
          deletedAt: post.deletedAt,
          recoverableUntil: post.purgeAfter,
        })),
        next: null,
      })
    },
  }
}
