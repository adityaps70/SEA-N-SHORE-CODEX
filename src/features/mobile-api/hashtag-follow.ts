import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { HashtagSummary } from '@/features/hashtags/repository'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1, G2): following a hashtag, with the website's own rules (features/hashtags/actions.ts and the
 * /hashtags/[tag] page): only an active account can follow or unfollow, and the change and the counts are the
 * website's repository calls (features/hashtags/repository.ts) with the bearer member's id. The website's action finds
 * the member from the cookie session; this never does.
 *
 * GET  /hashtags/:tag/follow                         { tag, following, followers, posts }
 * POST /hashtags/:tag/follow { following: boolean }  { tag, following, followers, posts }
 *
 * `tag` is the normalised tag (lower case, no "#"). As on the hashtag page, a valid tag nobody has used yet is not an
 * error: it answers 0 followers and 0 posts, and following it creates the tag (the repository's rule).
 */
export type MobileHashtagFollow = { tag: string; following: boolean; followers: number; posts: number }

/** The app's hashtag words (feed.ts hashtagPosts): the website's page answers 404 for these. */
const UNAVAILABLE = 'This hashtag isn’t available.'
const FAILED = 'We could not update this hashtag follow. Please try again.'
const followBody = z.object({ following: z.boolean() }).strict()

export function createMobileHashtagFollow(deps: {
  /** hashtags/page-param.ts: the normalised tag from the URL segment, or null when the database can't hold it. */
  hashtagFromParam: (raw: string) => string | null
  /** The website's access rule: account_status is 'active' (features/access/repository.ts accountActive). */
  accountActive: (profileId: string) => Promise<boolean>
  isFollowing: (profileId: string, tag: string) => Promise<boolean>
  follow: (profileId: string, tag: string) => Promise<unknown>
  unfollow: (profileId: string, tag: string) => Promise<unknown>
  summary: (tag: string) => Promise<HashtagSummary | null>
}) {
  function tagFor(raw: string) {
    return raw && raw.length <= 200 ? deps.hashtagFromParam(raw) : null
  }

  /** The hashtag page's counts: followers and posts from the tag's summary, 0 when it has none yet. */
  async function state(user: AwsVerifiedUser, tag: string): Promise<MobileHashtagFollow> {
    const [following, summary] = await Promise.all([deps.isFollowing(user.id, tag), deps.summary(tag)])
    return { tag, following, followers: summary?.followerCount ?? 0, posts: summary?.postCount ?? 0 }
  }

  return {
    /** GET /api/mobile/v1/hashtags/:tag/follow */
    async get(user: AwsVerifiedUser, rawTag: string) {
      const tag = tagFor(rawTag)
      if (!tag) return mobileError(404, 'not_found', UNAVAILABLE)
      return mobileJson(await state(user, tag))
    },

    /** POST /api/mobile/v1/hashtags/:tag/follow { following } */
    async set(user: AwsVerifiedUser, rawTag: string, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = followBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Send { following: true } or { following: false }.')
      const tag = tagFor(rawTag)
      if (!tag) return mobileError(404, 'not_found', UNAVAILABLE)
      // The website's action (mutateHashtagFollow): the account check and the change share one failure message.
      try {
        if (!await deps.accountActive(user.id)) return mobileError(403, 'not_permitted', 'Your account cannot follow hashtags right now.')
        if (parsed.data.following) await deps.follow(user.id, tag)
        else await deps.unfollow(user.id, tag)
        return mobileJson(await state(user, tag))
      } catch {
        return mobileError(500, 'server_error', FAILED)
      }
    },
  }
}
