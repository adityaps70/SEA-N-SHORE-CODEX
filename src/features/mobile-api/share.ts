import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { createFeedQueries } from '@/features/feed/queries'
import { repostInputSchema, sendPostInputSchema, shareRecipientSearchSchema } from '@/features/feed/schemas'
import { composeSharedPostMessage, sharedPostAuthorName } from '@/features/feed/share-message'
import { SHARE_RECIPIENT_LIMIT, toShareRecipient } from '@/features/feed/share-recipients'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import type { SendMessageInput } from '@/features/messaging/types'
import type { NetworkHubData } from '@/features/network/types'
import { toMobilePosts, type MobileVideoUrls } from './feed'
import { mobileError, mobileJson, readMobileJsonBody } from './http'
import { mentionIssueMessage } from './mention-ids'
import { mobileMessagingFailure } from './messages'

/**
 * Mobile app (API v1): the post menu's "Repost", "Repost with your thoughts" and "Send" (to a connection, in
 * Messages), with the website's own code: the repost service (features/feed/service.ts repostPost: the original must
 * be one the member can see, one repost each, the posting quota, mention notifications), the safety filter on the
 * thoughts, and the website's "Send" (features/feed/share-actions.ts sendPostToConnection: the post must be one the
 * member can see; messaging decides who may be messaged, an accepted and unblocked connection).
 *
 * Both carry text, so both use the exact paths the edge firewall exempts for text, with every id in the JSON body:
 * POST /posts { action: 'repost', postId, body?, mentionProfileIds?, organizationMentionIds? }   body: the member's
 *      thoughts, up to 3,000 characters (none: a plain repost); batch 6: the "@" tags in them, ids from GET /mentions
 *      (mention-ids.ts). postId is the original post, never a repost (the website reposts the original).
 *      → 201 { post }  the new repost as the feed shows it
 * POST /messages { action: 'send_post', postId, recipientId, note? }   note: up to 1,000 characters
 *      → 201 { conversationId }  the conversation with the connection, where the post's link was sent
 * GET  /messages/share-recipients[?q=<text>]   the member's connections that match (the website's "Send" search)
 *      → { recipients: [{ id, slug, fullName, avatarUrl, detail }], totalConnections }  at most 20
 *
 * Errors: 400 invalid_request (the website's words), 403 content_blocked (the safety filter), 403 not_permitted (not a
 * connection the member may message), 404 not_found (a post the member can't see), 409 conflict (already reposted),
 * 429 rate_limited (the posting quota). Never 401 for these: the app signs out on 401.
 */
export type MobileShareDependencies = {
  feedQueriesFor: (user: AwsVerifiedUser) => Pick<ReturnType<typeof createFeedQueries>, 'getPostById'>
  videos: MobileVideoUrls
  /** The website's repost service (features/feed/service.ts repostPost): the new repost's id. */
  repostPost: (actorId: string, sourcePostId: string, repost?: { body: string; mentionProfileIds: string[]; organizationMentionIds: string[] }) => Promise<string>
  assessText: (texts: string[]) => AutomatedModerationAssessment
  moderationBlockMessage: () => string
  flagForReview: (targetType: 'post', targetId: string, assessment: AutomatedModerationAssessment) => Promise<void>
  messageForErrorCode: (code: string) => string
  /** The website's network hub for the bearer member (features/network/queries.ts getNetworkHubFor). */
  networkHubFor: (user: AwsVerifiedUser, tab: 'connections', searchQuery: string) => Promise<Pick<NetworkHubData, 'profiles' | 'totalCount'>>
  /** The website's messaging service (features/messaging/service.ts), as features/mobile-api/production-messages.ts wires it. */
  messaging: {
    startDirectConversation: (actorId: string, targetProfileId: string) => Promise<string>
    sendMessage: (actorId: string, input: SendMessageInput) => Promise<unknown>
  }
  /** The link the website sends (features/feed/share-message.ts postShareUrl). */
  postShareUrl: (postId: string) => Promise<string>
  newId: () => string
}

/** Thoughts may be 3,000 characters of up to 4 bytes each, with their JSON around them. */
export const MOBILE_REPOST_BODY_MAX_BYTES = 32 * 1024

const REPOST_UNAVAILABLE = 'This post is no longer available to repost.'
const SHARE_UNAVAILABLE = 'This post is no longer available to share.'
const QUOTA_CODES = new Set(['feed_post_rate_limited'])

const repostBody = z.object({
  action: z.literal('repost'),
  postId: z.unknown(),
  body: z.unknown().optional(),
  mentionProfileIds: z.unknown().optional(),
  organizationMentionIds: z.unknown().optional(),
}).strict()
const sendBody = z.object({ action: z.literal('send_post'), postId: z.unknown(), recipientId: z.unknown(), note: z.unknown().optional() }).strict()

function errorCode(error: unknown) {
  return error instanceof Error ? error.message : ''
}

export function createMobileShare(deps: MobileShareDependencies) {
  return {
    /** POST /api/mobile/v1/posts { action: 'repost', postId, body? } */
    async repost(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request, MOBILE_REPOST_BODY_MAX_BYTES)
      if (!body.ok) return body.response
      const shape = repostBody.safeParse(body.body)
      if (!shape.success) return mobileError(400, 'invalid_request', 'Choose a post to repost.')
      if (typeof shape.data.postId !== 'string' || !z.string().uuid().safeParse(shape.data.postId).success) {
        return mobileError(404, 'not_found', REPOST_UNAVAILABLE)
      }
      const parsed = repostInputSchema.safeParse({
        postId: shape.data.postId,
        body: shape.data.body,
        mentionProfileIds: shape.data.mentionProfileIds,
        organizationMentionIds: shape.data.organizationMentionIds,
      })
      if (!parsed.success) {
        const message = parsed.error.issues.find((issue) => issue.path[0] === 'body')?.message ?? mentionIssueMessage(parsed.error.issues)
        return mobileError(400, 'invalid_request', message ?? 'Choose a post to repost.')
      }
      const commentary = parsed.data.body
      // The website checks the thoughts before anything else, and stores nothing it refuses.
      const moderation = commentary ? deps.assessText([commentary]) : null
      if (moderation?.decision === 'block') return mobileError(403, 'content_blocked', deps.moderationBlockMessage())

      const queries = deps.feedQueriesFor(user)
      if (!await queries.getPostById(parsed.data.postId)) return mobileError(404, 'not_found', REPOST_UNAVAILABLE)
      let repostId: string
      try {
        repostId = commentary
          ? await deps.repostPost(user.id, parsed.data.postId, { body: commentary, mentionProfileIds: parsed.data.mentionProfileIds, organizationMentionIds: parsed.data.organizationMentionIds })
          : await deps.repostPost(user.id, parsed.data.postId)
      } catch (error) {
        const code = errorCode(error)
        if (code === 'feed_repost_duplicate') return mobileError(409, 'conflict', 'You already reposted this post.')
        if (code === 'feed_repost_source_unavailable' || code === 'feed_interaction_unavailable') return mobileError(404, 'not_found', REPOST_UNAVAILABLE)
        if (QUOTA_CODES.has(code)) return mobileError(429, 'rate_limited', deps.messageForErrorCode(code))
        throw error
      }
      if (moderation) await deps.flagForReview('post', repostId, moderation)

      const created = await queries.getPostById(repostId)
      const [post] = created ? await toMobilePosts([created], deps.videos) : []
      if (!post) return mobileError(404, 'not_found', 'Your repost was published but can’t be shown yet. Pull to refresh.')
      return mobileJson({ post }, { status: 201 })
    },

    /** POST /api/mobile/v1/messages { action: 'send_post', postId, recipientId, note? } */
    async sendPost(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const shape = sendBody.safeParse(body.body)
      if (!shape.success) return mobileError(400, 'invalid_request', 'Choose a connection to send this post to.')
      const parsed = sendPostInputSchema.safeParse({ postId: shape.data.postId, recipientProfileId: shape.data.recipientId, note: shape.data.note })
      if (!parsed.success) {
        const message = parsed.error.issues.find((issue) => issue.path[0] === 'note')?.message
        return mobileError(400, 'invalid_request', message ?? 'Choose a connection to send this post to.')
      }
      if (parsed.data.recipientProfileId === user.id) {
        return mobileError(400, 'invalid_request', 'Choose one of your connections. You cannot send a post to yourself.')
      }
      const post = await deps.feedQueriesFor(user).getPostById(parsed.data.postId)
      if (!post) return mobileError(404, 'not_found', SHARE_UNAVAILABLE)

      try {
        const conversationId = await deps.messaging.startDirectConversation(user.id, parsed.data.recipientProfileId)
        await deps.messaging.sendMessage(user.id, {
          conversationId,
          clientMessageId: deps.newId(),
          body: composeSharedPostMessage({ note: parsed.data.note, authorName: sharedPostAuthorName(post), url: await deps.postShareUrl(post.id) }),
        })
        return mobileJson({ conversationId }, { status: 201 })
      } catch (error) {
        return mobileMessagingFailure(error)
      }
    },

    /** GET /api/mobile/v1/messages/share-recipients[?q=<text>] */
    async recipients(user: AwsVerifiedUser, request: Request) {
      const parsed = shareRecipientSearchSchema.safeParse({ query: new URL(request.url).searchParams.get('q') ?? '' })
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Search with 80 characters or fewer.')
      const hub = await deps.networkHubFor(user, 'connections', parsed.data.query)
      return mobileJson({
        recipients: hub.profiles.slice(0, SHARE_RECIPIENT_LIMIT).map(toShareRecipient),
        totalConnections: hub.totalCount,
      })
    },
  }
}
