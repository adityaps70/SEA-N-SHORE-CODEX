import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { createFeedQueries } from '@/features/feed/queries'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1), parity part C: two small post routes the website already has, with its rules and words.
 *
 * GET  /posts/publishers   the website composer's "Post as" list (features/feed/queries getPostingOrganizations: the
 *      verified organizations the member is an approved owner, administrator or content manager of), sorted by name
 *      → 200 { organizations: [{ id, slug, name, logoUrl }] }   [] for a member who manages no page
 *      The app publishes as one with POST /posts { companyId } (create-post.ts).
 * POST /posts/:id/feedback { kind: 'show_less' }   "Show less like this" in the post menu (features/signals/actions.ts
 *      feedFeedbackAction): remembers the post's author, organization and category so "Top for you" shows fewer like it
 *      → 200 { recorded: true }
 *      Errors: 400 "Invalid post." (a bad id or body), 404 "This post isn’t available." (a post this member can't see:
 *      the website's repository would record feedback on any post id, so the route checks visibility first), 403
 *      not_permitted on the member's own post or one they may delete (the website's menu never offers it there), 503
 *      "We could not save that. Please try again."
 *
 * No text is posted: `kind` is one fixed word, so the edge firewall needs no change. Never 401 for these.
 */
type FeedQueries = Pick<ReturnType<typeof createFeedQueries>, 'getPostById' | 'getPostingOrganizations'>

export type MobilePostExtrasDependencies = {
  /** Bearer-bound feed reads (feedQueriesFor(user)): visibility, blocks and posting rights as on the website. */
  feedQueriesFor: (user: AwsVerifiedUser) => FeedQueries
  /** The website's feedback record (signalsRepository.recordFeedFeedback): false when the post is gone. */
  recordFeedback: (viewerId: string, postId: string, kind: 'show_less') => Promise<boolean>
  /** Fire-and-forget metric the website counts after feedback ('feed.show_less'). */
  countMetric: (metric: string) => void
}

const INVALID_POST = 'Invalid post.'
const POST_UNAVAILABLE = 'This post isn’t available.'
const COULD_NOT_SAVE = 'We could not save that. Please try again.'
const uuid = z.string().uuid()
const feedbackBody = z.object({ kind: z.literal('show_less') }).strict()

export function createMobilePostExtras(deps: MobilePostExtrasDependencies) {
  return {
    /** GET /api/mobile/v1/posts/publishers */
    async publishers(user: AwsVerifiedUser) {
      const organizations = await deps.feedQueriesFor(user).getPostingOrganizations()
      return mobileJson({
        organizations: organizations.map((organization) => ({
          id: organization.id,
          slug: organization.slug,
          name: organization.name,
          logoUrl: organization.logoUrl,
        })),
      })
    },

    /** POST /api/mobile/v1/posts/:id/feedback */
    async feedback(user: AwsVerifiedUser, postId: string, request: Request) {
      if (!uuid.safeParse(postId).success) return mobileError(400, 'invalid_request', INVALID_POST)
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = feedbackBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', INVALID_POST)
      const post = await deps.feedQueriesFor(user).getPostById(postId)
      if (!post) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      // The website's menu offers "Show less like this" only on posts that are not the member's own to manage.
      if (post.viewerOwns || post.viewerCanDelete) return mobileError(403, 'not_permitted', 'You can’t ask to see less of your own post.')
      let recorded: boolean
      try {
        recorded = await deps.recordFeedback(user.id, postId, parsed.data.kind)
      } catch {
        return mobileError(503, 'temporarily_unavailable', COULD_NOT_SAVE)
      }
      if (!recorded) return mobileError(503, 'temporarily_unavailable', COULD_NOT_SAVE)
      deps.countMetric(`feed.${parsed.data.kind}`)
      return mobileJson({ recorded: true })
    },
  }
}
