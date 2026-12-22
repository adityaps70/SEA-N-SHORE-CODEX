import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { createFeedQueries } from '@/features/feed/queries'
import { pollVoteSchema } from '@/features/feed/schemas'
import { toMobilePost, type MobilePostCore } from './feed'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1), batch 1: voting in a poll, and the feed's "N new posts" count, with the website's own feed code.
 *
 * POST /posts/:id/vote { optionId }
 *      → 200 { poll }  the post's poll after the vote, in the shape MobilePost.poll has
 *        ({ options: [{ id, label, votes }], totalVotes, viewerOptionId })
 *   The website's rules (features/feed/service.ts setPollVote): the post must be one the viewer can see and interact
 *   with, the option must belong to its poll, and a member may change their vote (one vote per member per poll).
 *   Errors: 400 invalid_request (bad body, an option that isn't this poll's, a post that isn't a poll), 404 not_found
 *   (a post the viewer can't see). Never 401: the app signs out on 401.
 *
 * GET /feed/new-count?since=<ISO time>
 *      → 200 { count }  how many posts from the member's network arrived after `since` that they haven't seen
 *   The website's count (features/feed/actions.ts countNewTopPosts → features/ranking/feed-candidates.ts
 *   countNewPosts), used by its "N new posts" button in both feed modes (features/feed/components/home-feed.tsx):
 *   - Top for you: the website sends the time its snapshot was built; the app sends the time it loaded the first page
 *     of the feed (the snapshot is built for that load).
 *   - Recent: the newest post's createdAt on the list.
 *   Posts the member has already seen are never counted, nor their own. The website asks every 60 seconds while the
 *   page is visible, and at once on a realtime `feed.post_created` / `feed.post_reposted` hint, without polling while
 *   the live connection is up. 400 invalid_request for a missing or malformed `since`.
 */

type FeedQueries = Pick<ReturnType<typeof createFeedQueries>, 'getPostById'>

export type MobilePollNewPostsDependencies = {
  feedQueriesFor: (user: AwsVerifiedUser) => FeedQueries
  /** The website's poll service (features/feed/service.ts setPollVote). */
  setPollVote: (actorId: string, postId: string, optionId: string) => Promise<unknown>
  /** The website's "N new posts" count (features/ranking/feed-candidates.ts countNewPosts). */
  countNewPosts: (viewerId: string, since: Date) => Promise<number>
}

const POST_UNAVAILABLE = 'This post isn’t available.'
/** The website's words for any vote it could not record (features/feed/actions.ts setPollVote). */
const VOTE_FAILED = 'We could not record your vote.'
const INVALID_OPTION = 'Invalid poll option.'

const voteBody = z.object({ optionId: z.unknown() })
/** The website's check (countNewTopPosts): ISO text with an offset. */
const sinceSchema = z.string().max(64).datetime({ offset: true })

function errorCode(error: unknown) {
  return error instanceof Error ? error.message : ''
}

export function createMobilePollNewPosts(deps: MobilePollNewPostsDependencies) {
  return {
    /** POST /api/mobile/v1/posts/:id/vote */
    async vote(user: AwsVerifiedUser, postId: string, request: Request) {
      if (!z.string().uuid().safeParse(postId).success) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const shape = voteBody.safeParse(body.body)
      const parsed = shape.success ? pollVoteSchema.safeParse({ postId, optionId: shape.data.optionId }) : null
      if (!parsed?.success) return mobileError(400, 'invalid_request', INVALID_OPTION)

      const queries = deps.feedQueriesFor(user)
      const post = await queries.getPostById(postId)
      if (!post) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      if (!post.poll) return mobileError(400, 'invalid_request', VOTE_FAILED)
      try {
        await deps.setPollVote(user.id, parsed.data.postId, parsed.data.optionId)
      } catch (error) {
        const code = errorCode(error)
        if (code === 'feed_interaction_unavailable') return mobileError(404, 'not_found', POST_UNAVAILABLE)
        if (code === 'feed_poll_option_unavailable') return mobileError(400, 'invalid_request', VOTE_FAILED)
        throw error
      }

      const refreshed = await queries.getPostById(postId)
      const poll: MobilePostCore['poll'] = refreshed ? toMobilePost(refreshed).poll : null
      if (!poll) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      return mobileJson({ poll })
    },

    /** GET /api/mobile/v1/feed/new-count?since=<ISO time> */
    async newCount(user: AwsVerifiedUser, request: Request) {
      const since = sinceSchema.safeParse(new URL(request.url).searchParams.get('since'))
      if (!since.success) return mobileError(400, 'invalid_request', 'Send the time of the newest post you have, as ISO text.')
      const count = await deps.countNewPosts(user.id, new Date(since.data))
      return mobileJson({ count })
    },
  }
}
