import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import type { createFeedQueries } from '@/features/feed/queries'
import { commentInputSchema, reactionSchema, updateCommentInputSchema } from '@/features/feed/schemas'
import { EMPTY_REACTION_SUMMARY, reactionCount, type FeedComment, type FeedPost, type PostReactionType, type ReactionSummary } from '@/features/feed/types'
import { toMobileAuthor, toMobileMentions, toMobileOrganizationMentions, type MobileAuthor, type MobileMention, type MobileOrganizationMention } from './feed'
import { mobileError, mobileJson, readMobileJsonBody } from './http'
import { mentionIssueMessage, mentionLimitMessage, mergedMentions } from './mention-ids'

/**
 * Mobile app (API v1): reacting to a post and its comments, with the website's own feed code (features/feed): the
 * post must be one the viewer can see (the website's post-page rule: blocks, private groups, deleted posts), and the
 * reaction and comment services, safety filter, length limits, per-member quotas and notifications are the website's.
 *
 * POST /posts/:id/reaction { reaction: 'like' | 'support' | 'respect' | 'on_point' | null }   null removes it
 *      → 200 { reaction, reactions }  (the viewer's reaction and the post's total)
 * GET  /posts/:id/comments[?cursor=<token>]
 *      → { comments, nextCursor }  top-level comments oldest first, 10 a page (the website's "View more comments"
 *        step), each with its replies (one level, oldest first, as the website's thread shows them)
 * POST /comments { postId, body, parentId?, mentionProfileIds?, organizationMentionIds? }   (preferred: the edge
 *      firewall's exact text path, every id in the body). Batch 6: the "@" tags, ids from GET /mentions (mention-ids.ts).
 * POST /posts/:id/comments { body, parentId? }   the same, with the post id in the path
 *      → 201 { comment, comments }  (the new comment and the post's new comment total)
 *
 * Batch 1 (January), the website's comment menu and "Like" on a comment:
 * POST   /comments/:id/reaction { reaction: 'like' | 'support' | 'respect' | 'on_point' | null }   null removes it
 *        → 200 { reaction, reactions }  (the viewer's reaction and the comment's new total)
 * POST   /comments { action: 'edit', commentId, body, mentionProfileIds?, organizationMentionIds? }   edit your own
 *        comment, on the firewall's exact text path
 *        → 200 { comment }  (as the thread now shows it). The website's 15-minute edit window applies.
 * DELETE /comments/:id
 *        → 200 { commentId, comment, comments }  `comment` is the "Comment deleted" placeholder when replies remain
 *          (as the website shows it), otherwise null; `comments` is the post's new comment total.
 * Comments come oldest first, as on the website, which has no "Most relevant" order for them.
 *
 * A reply to a reply joins the same thread (the website keeps one level), so `parentId` of a reply is always its
 * top-level comment. A top-level comment that was deleted while replies remain comes back as a placeholder, as the
 * website shows "Comment deleted": empty `body`, author `{ id: '', slug: '', fullName: 'Comment deleted' }`.
 *
 * Errors: 400 invalid_request (bad body, empty or over 2,000 characters), 403 content_blocked (the safety filter's
 * refusal, the website's words), 403 not_permitted (someone else's comment, or the edit window has closed), 404 not_found (a post or comment the viewer can't see), 429 rate_limited (the
 * website's per-member quota). Never 401 for these: the app signs out on 401.
 */
export type MobileComment = {
  id: string
  createdAt: string
  body: string
  author: MobileAuthor
  /** Comments are never published as an organization today; kept for the app's shared post/comment header. */
  organization: { slug: string; name: string; logoUrl: string | null } | null
  /** The top-level comment this replies to, or null for a top-level comment. */
  parentId: string | null
  /** Top-level comments: their replies, oldest first. Always empty on a reply. */
  replies: MobileComment[]
  /** When the text was last changed, for the website's "Edited"; null when it never was (and on a deleted comment). */
  editedAt: string | null
  /** Reactions ("likes") on the comment: the total and how many of each. Zero on a deleted comment. */
  counts: { reactions: number; byReaction: ReactionSummary }
  /** `reaction`: the viewer's own reaction or null. `canEdit`: the website shows "Edit" (own comment, within 15 minutes). */
  viewer: { owns: boolean; reaction: PostReactionType | null; canEdit: boolean }
  /** Members and organization pages tagged with "@" in the body (empty on a deleted comment). */
  mentions: MobileMention[]
  organizationMentions: MobileOrganizationMention[]
}

export type MobileCommentsPage = { comments: MobileComment[]; nextCursor: string | null }

/** The website's comment thread reveals top-level comments 10 at a time ("View N more comments"). */
export const MOBILE_COMMENTS_PAGE_SIZE = 10

const POST_UNAVAILABLE = 'This post isn’t available.'
const COMMENT_UNAVAILABLE = 'The comment you’re replying to isn’t available.'
const THIS_COMMENT_UNAVAILABLE = 'This comment isn’t available.'
const NOT_YOUR_COMMENT = 'You can only change your own comments.'
const EDIT_EXPIRED = 'Comments can only be edited for 15 minutes after posting.'
const DELETED_AUTHOR: MobileAuthor = { id: '', slug: '', fullName: 'Comment deleted', avatarUrl: null, headline: null, rank: null, currentOrganization: null, foundingMember: false }

type FeedQueries = Pick<ReturnType<typeof createFeedQueries>, 'getPostById' | 'getAllPostComments'>

export type MobilePostInteractionDependencies = {
  feedQueriesFor: (user: AwsVerifiedUser) => FeedQueries
  /** The website's reaction service (features/feed/service.ts setPostReaction). */
  setPostReaction: (actorId: string, postId: string, reaction: PostReactionType | null) => Promise<unknown>
  /** The website's comment service (features/feed/service.ts addComment): returns the new comment's id. */
  addComment: (actorId: string, postId: string, body: string, parentCommentId: string | null, mentionProfileIds: string[], organizationMentionIds: string[]) => Promise<string>
  /**
   * The comment's post, if the viewer may act on it: the website services' own check (features/feed/repository.ts
   * getCommentForInteraction: not deleted, post not deleted, no block either way), for the member's id.
   */
  commentForInteraction: (actorId: string, commentId: string) => Promise<{ postId: string } | null>
  /** The website's comment reaction service (features/feed/service.ts setCommentReaction). */
  setCommentReaction: (actorId: string, commentId: string, reaction: PostReactionType | null) => Promise<unknown>
  /** The website's comment edit service (features/feed/service.ts updateComment): own comment, within 15 minutes. */
  updateComment: (actorId: string, commentId: string, body: string, mentionProfileIds: string[], organizationMentionIds: string[]) => Promise<unknown>
  /** The website's comment delete service (features/feed/service.ts deleteComment): own comment only. */
  deleteComment: (actorId: string, commentId: string) => Promise<unknown>
  /** The website's safety filter (features/moderation/automated.ts). */
  assessText: (texts: string[]) => AutomatedModerationAssessment
  moderationBlockMessage: () => string
  /** Queues text the filter let through for review (features/feed/automated-moderation-flag.ts). */
  flagForReview: (targetType: 'comment', targetId: string, assessment: AutomatedModerationAssessment) => Promise<void>
  /** The website's plain words for an error code (lib/errors/user-messages.ts). */
  messageForErrorCode: (code: string) => string
}

const uuid = z.string().uuid()
const reactionBody = z.object({ reaction: reactionSchema.nullable() })
const commentBody = z.object({
  body: z.unknown(),
  parentId: z.unknown().optional(),
  mentionProfileIds: z.unknown().optional(),
  organizationMentionIds: z.unknown().optional(),
})
const commentBodyWithPost = commentBody.extend({ postId: z.unknown() })
const editBody = z.object({
  action: z.literal('edit'),
  commentId: z.unknown(),
  body: z.unknown(),
  mentionProfileIds: z.unknown().optional(),
  organizationMentionIds: z.unknown().optional(),
})

const commentsCursor = z.object({ createdAt: z.string().datetime({ offset: true }), id: uuid }).strict()
type CommentsCursor = z.infer<typeof commentsCursor>

export function encodeCommentsCursor(cursor: CommentsCursor) {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url')
}

export function decodeCommentsCursor(value: string): CommentsCursor | null {
  if (value.length > 200) return null
  try {
    const parsed = commentsCursor.safeParse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function errorCode(error: unknown) {
  return error instanceof Error ? error.message : ''
}

/** Timestamps may arrive as Date objects from the database driver; compare and encode them as instants. */
function instant(value: string | Date) {
  return new Date(value).getTime()
}

function iso(value: string | Date) {
  return new Date(value).toISOString()
}

function byTime(a: FeedComment, b: FeedComment) {
  return instant(a.createdAt) - instant(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/** The website's "Edited": the text changed after it was posted (comment-thread.tsx). */
function editedAt(comment: FeedComment) {
  const updated = comment.updatedAt ? new Date(comment.updatedAt).getTime() : Number.NaN
  return Number.isFinite(updated) && updated > instant(comment.createdAt) ? iso(comment.updatedAt!) : null
}

function commentReactions(comment: FeedComment) {
  return comment.reactionCount ?? (comment.reactionSummary ? reactionCount(comment.reactionSummary) : 0)
}

function toMobileComment(comment: FeedComment, replies: FeedComment[] = []): MobileComment {
  const deleted = Boolean(comment.deleted)
  return {
    id: comment.id,
    createdAt: iso(comment.createdAt),
    body: deleted ? '' : comment.body,
    author: deleted ? DELETED_AUTHOR : toMobileAuthor(comment.author),
    organization: null,
    parentId: comment.parentCommentId ?? null,
    replies: replies.map((reply) => toMobileComment(reply)),
    editedAt: deleted ? null : editedAt(comment),
    counts: deleted
      ? { reactions: 0, byReaction: { ...EMPTY_REACTION_SUMMARY } }
      : { reactions: commentReactions(comment), byReaction: { ...EMPTY_REACTION_SUMMARY, ...comment.reactionSummary } },
    viewer: {
      owns: !deleted && Boolean(comment.viewerOwns),
      reaction: deleted ? null : comment.viewerReaction ?? null,
      canEdit: !deleted && Boolean(comment.canEdit),
    },
    mentions: deleted ? [] : toMobileMentions(comment.mentions),
    organizationMentions: deleted ? [] : toMobileOrganizationMentions(comment.organizationMentions),
  }
}

/**
 * The website's thread: top-level comments (a deleted one stays while it has live replies, as the repository returns
 * it), each with its live replies. Oldest first.
 */
export function toMobileThreads(comments: FeedComment[]): MobileComment[] {
  const sorted = [...comments].sort(byTime)
  const replies = new Map<string, FeedComment[]>()
  for (const comment of sorted) {
    if (!comment.parentCommentId || comment.deleted) continue
    replies.set(comment.parentCommentId, [...(replies.get(comment.parentCommentId) ?? []), comment])
  }
  return sorted.filter((comment) => !comment.parentCommentId).map((root) => toMobileComment(root, replies.get(root.id) ?? []))
}

/** One comment as the thread shows it (a top-level one with its replies), or null when the thread no longer has it. */
export function findInThreads(threads: MobileComment[], commentId: string): MobileComment | null {
  for (const thread of threads) {
    if (thread.id === commentId) return thread
    const reply = thread.replies.find((item) => item.id === commentId)
    if (reply) return reply
  }
  return null
}

/**
 * The mentions to keep when the app edits a comment: a mention stays while its "@Name" is still in the text, as the
 * website's editor keeps it; one whose name was removed is dropped. Batch 6: the ids the app sends with the edit are
 * the tags it added (mention-ids.ts).
 */
export function keptMentions(comment: FeedComment | undefined, body: string) {
  return {
    mentionProfileIds: (comment?.mentions ?? []).filter((mention) => body.includes(`@${mention.fullName}`)).map((mention) => mention.profileId),
    organizationMentionIds: (comment?.organizationMentions ?? []).filter((mention) => body.includes(`@${mention.name}`)).map((mention) => mention.companyId),
  }
}

export function pageComments(threads: MobileComment[], cursor: CommentsCursor | null, pageSize = MOBILE_COMMENTS_PAGE_SIZE): MobileCommentsPage {
  const start = cursor
    ? threads.findIndex((thread) => instant(thread.createdAt) > instant(cursor.createdAt)
      || (instant(thread.createdAt) === instant(cursor.createdAt) && thread.id > cursor.id))
    : 0
  const rest = start < 0 ? [] : threads.slice(start)
  const page = rest.slice(0, pageSize)
  const last = page.at(-1)
  return {
    comments: page,
    nextCursor: rest.length > pageSize && last ? encodeCommentsCursor({ createdAt: last.createdAt, id: last.id }) : null,
  }
}

function reactionTotal(post: FeedPost) {
  return post.reactionCount ?? post.likeCount
}

function viewerReaction(post: FeedPost): PostReactionType | null {
  return post.viewerReaction ?? (post.viewerLiked ? 'like' : null)
}

export function createMobilePostInteractions(deps: MobilePostInteractionDependencies) {
  function quotaFailure(error: unknown) {
    const code = errorCode(error)
    if (code === 'feed_reaction_rate_limited' || code === 'feed_comment_rate_limited') {
      return mobileError(429, 'rate_limited', deps.messageForErrorCode(code))
    }
    return null
  }

  function commentInputFailure(issues: z.ZodError['issues'], body: unknown) {
    const message = issues.find((issue) => issue.path[0] === 'body')?.message
    if (typeof body === 'string' && message) return mobileError(400, 'invalid_request', message)
    return mobileError(400, 'invalid_request', mentionIssueMessage(issues) ?? 'Write a comment first.')
  }

  async function createComment(user: AwsVerifiedUser, postId: unknown, input: { body: unknown; parentId?: unknown; mentionProfileIds?: unknown; organizationMentionIds?: unknown }) {
    if (typeof postId !== 'string' || !uuid.safeParse(postId).success) return mobileError(404, 'not_found', POST_UNAVAILABLE)
    if (input.parentId != null && (typeof input.parentId !== 'string' || !uuid.safeParse(input.parentId).success)) {
      return mobileError(404, 'not_found', COMMENT_UNAVAILABLE)
    }
    const parsed = commentInputSchema.safeParse({
      postId,
      body: input.body,
      parentCommentId: input.parentId ?? undefined,
      mentionProfileIds: input.mentionProfileIds,
      organizationMentionIds: input.organizationMentionIds,
    })
    if (!parsed.success) return commentInputFailure(parsed.error.issues, input.body)
    // The website checks the text before anything else, and stores nothing it refuses.
    const moderation = deps.assessText([parsed.data.body])
    if (moderation.decision === 'block') return mobileError(403, 'content_blocked', deps.moderationBlockMessage())

    const queries = deps.feedQueriesFor(user)
    if (!await queries.getPostById(postId)) return mobileError(404, 'not_found', POST_UNAVAILABLE)
    let commentId: string
    try {
      commentId = await deps.addComment(user.id, postId, parsed.data.body, parsed.data.parentCommentId ?? null, parsed.data.mentionProfileIds, parsed.data.organizationMentionIds)
    } catch (error) {
      const code = errorCode(error)
      if (code === 'feed_interaction_unavailable') return mobileError(404, 'not_found', POST_UNAVAILABLE)
      if (code === 'feed_comment_parent_unavailable') return mobileError(404, 'not_found', COMMENT_UNAVAILABLE)
      const quota = quotaFailure(error)
      if (quota) return quota
      throw error
    }
    await deps.flagForReview('comment', commentId, moderation)

    const post = await queries.getPostById(postId)
    const comment = post?.comments.find((item) => item.id === commentId)
    if (!post || !comment) return mobileError(404, 'not_found', POST_UNAVAILABLE)
    return mobileJson({ comment: toMobileComment(comment), comments: post.commentCount }, { status: 201 })
  }

  function commentFailure(error: unknown) {
    const code = errorCode(error)
    if (code === 'feed_interaction_unavailable') return mobileError(404, 'not_found', THIS_COMMENT_UNAVAILABLE)
    if (code === 'feed_comment_mutation_forbidden') return mobileError(403, 'not_permitted', NOT_YOUR_COMMENT)
    if (code === 'feed_comment_edit_expired') return mobileError(403, 'not_permitted', EDIT_EXPIRED)
    const quota = quotaFailure(error)
    if (quota) return quota
    throw error
  }

  async function editComment(user: AwsVerifiedUser, input: { commentId: unknown; body: unknown; mentionProfileIds?: unknown; organizationMentionIds?: unknown }) {
    if (typeof input.commentId !== 'string' || !uuid.safeParse(input.commentId).success) return mobileError(404, 'not_found', THIS_COMMENT_UNAVAILABLE)
    const commentId = input.commentId
    const parsed = updateCommentInputSchema.safeParse({
      commentId,
      body: input.body,
      mentionProfileIds: input.mentionProfileIds,
      organizationMentionIds: input.organizationMentionIds,
    })
    if (!parsed.success) return commentInputFailure(parsed.error.issues, input.body)
    // As the website: the text is checked first, and nothing it refuses is stored.
    const moderation = deps.assessText([parsed.data.body])
    if (moderation.decision === 'block') return mobileError(403, 'content_blocked', deps.moderationBlockMessage())

    const target = await deps.commentForInteraction(user.id, commentId)
    if (!target) return mobileError(404, 'not_found', THIS_COMMENT_UNAVAILABLE)
    const queries = deps.feedQueriesFor(user)
    const before = await queries.getAllPostComments(target.postId)
    if (!before) return mobileError(404, 'not_found', THIS_COMMENT_UNAVAILABLE)
    // Batch 6: the tags still in the text, and the ones the app added, by the website's limits.
    const mentions = mergedMentions(keptMentions(before.find((item) => item.id === commentId), parsed.data.body), parsed.data)
    const tooMany = mentionLimitMessage(mentions)
    if (tooMany) return mobileError(400, 'invalid_request', tooMany)
    try {
      await deps.updateComment(user.id, commentId, parsed.data.body, mentions.mentionProfileIds, mentions.organizationMentionIds)
    } catch (error) {
      return commentFailure(error)
    }
    await deps.flagForReview('comment', commentId, moderation)

    const after = await queries.getAllPostComments(target.postId)
    const comment = after ? findInThreads(toMobileThreads(after), commentId) : null
    if (!comment) return mobileError(404, 'not_found', THIS_COMMENT_UNAVAILABLE)
    return mobileJson({ comment })
  }

  return {
    /** POST /api/mobile/v1/posts/:id/reaction */
    async react(user: AwsVerifiedUser, postId: string, request: Request) {
      if (!uuid.safeParse(postId).success) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = reactionBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Invalid reaction.')
      const reaction = parsed.data.reaction

      const post = await deps.feedQueriesFor(user).getPostById(postId)
      if (!post) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      try {
        await deps.setPostReaction(user.id, postId, reaction)
      } catch (error) {
        if (errorCode(error) === 'feed_interaction_unavailable') return mobileError(404, 'not_found', POST_UNAVAILABLE)
        const quota = quotaFailure(error)
        if (quota) return quota
        throw error
      }
      // The total as the website's card shows it after the change: the viewer's own reaction is one of them.
      const before = viewerReaction(post) ? 1 : 0
      const after = reaction ? 1 : 0
      return mobileJson({ reaction, reactions: Math.max(0, reactionTotal(post) - before + after) })
    },

    /** GET /api/mobile/v1/posts/:id/comments[?cursor=<token>] */
    async comments(user: AwsVerifiedUser, postId: string, request: Request) {
      if (!uuid.safeParse(postId).success) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      const cursorParam = new URL(request.url).searchParams.get('cursor')
      const cursor = cursorParam === null ? null : decodeCommentsCursor(cursorParam)
      if (cursorParam !== null && !cursor) return mobileError(400, 'invalid_request', 'These comments have changed. Pull to refresh.')
      const comments = await deps.feedQueriesFor(user).getAllPostComments(postId)
      if (!comments) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      return mobileJson(pageComments(toMobileThreads(comments), cursor))
    },

    /** POST /api/mobile/v1/posts/:id/comments { body, parentId? } */
    async commentOnPost(user: AwsVerifiedUser, postId: string, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = commentBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Write a comment first.')
      return createComment(user, postId, parsed.data)
    },

    /** POST /api/mobile/v1/comments { postId, body, parentId? }, or { action: 'edit', commentId, body } */
    async comment(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const action = typeof body.body === 'object' && body.body !== null ? (body.body as { action?: unknown }).action : undefined
      if (action !== undefined) {
        const edit = editBody.safeParse(body.body)
        if (!edit.success) return mobileError(400, 'invalid_request', 'Unknown comment action.')
        return editComment(user, edit.data)
      }
      const parsed = commentBodyWithPost.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Write a comment first.')
      return createComment(user, parsed.data.postId, parsed.data)
    },

    /** POST /api/mobile/v1/comments/:id/reaction { reaction } */
    async reactToComment(user: AwsVerifiedUser, commentId: string, request: Request) {
      if (!uuid.safeParse(commentId).success) return mobileError(404, 'not_found', THIS_COMMENT_UNAVAILABLE)
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = reactionBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Invalid reaction.')
      const reaction = parsed.data.reaction

      const target = await deps.commentForInteraction(user.id, commentId)
      if (!target) return mobileError(404, 'not_found', THIS_COMMENT_UNAVAILABLE)
      try {
        await deps.setCommentReaction(user.id, commentId, reaction)
      } catch (error) {
        return commentFailure(error)
      }
      // The total as the thread now shows it to this viewer.
      const comments = await deps.feedQueriesFor(user).getAllPostComments(target.postId)
      const comment = comments?.find((item) => item.id === commentId)
      return mobileJson({ reaction, reactions: comment ? commentReactions(comment) : reaction ? 1 : 0 })
    },

    /** DELETE /api/mobile/v1/comments/:id */
    async deleteComment(user: AwsVerifiedUser, commentId: string) {
      if (!uuid.safeParse(commentId).success) return mobileError(404, 'not_found', THIS_COMMENT_UNAVAILABLE)
      const target = await deps.commentForInteraction(user.id, commentId)
      if (!target) return mobileError(404, 'not_found', THIS_COMMENT_UNAVAILABLE)
      try {
        await deps.deleteComment(user.id, commentId)
      } catch (error) {
        return commentFailure(error)
      }
      const queries = deps.feedQueriesFor(user)
      const [comments, post] = await Promise.all([queries.getAllPostComments(target.postId), queries.getPostById(target.postId)])
      return mobileJson({
        commentId,
        comment: comments ? findInThreads(toMobileThreads(comments), commentId) : null,
        comments: post ? post.commentCount : null,
      })
    },
  }
}
