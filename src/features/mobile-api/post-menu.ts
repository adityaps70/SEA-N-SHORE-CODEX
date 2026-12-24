import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { createFeedQueries } from '@/features/feed/queries'
import { REPOST_COMMENTARY_MAX, updatePostInputSchema } from '@/features/feed/schemas'
import type { FeedPost, PostAudience } from '@/features/feed/types'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import { MOBILE_POST_BODY_MAX_BYTES } from './create-post'
import { toMobilePosts, type MobilePost, type MobileVideoUrls } from './feed'
import { mobileError, mobileJson, readMobileJsonBody } from './http'
import { mentionIssueMessage, mentionLimitMessage, mergedMentions } from './mention-ids'

/**
 * Mobile app (API v1): the post menu (⋯) and the saved posts list, with the website's own feed code (features/feed
 * service and queries, features/signals for mute) for the member behind the bearer token. Each route does what the
 * website's post card does (features/feed/components/post-card.tsx), with the same checks and words.
 *
 * POST   /posts { action: 'edit', postId, body, audience?, mentionProfileIds?, organizationMentionIds? }   edit a
 *        post's text (the author, or an admin of the organization it was published as). The edge firewall's exact
 *        text path; a body without `action` publishes a new post (create-post.ts). Members and organization pages
 *        already tagged with "@" stay tagged while "@<name>" is still in the text, as the website's editor keeps them;
 *        batch 6: the ids the app sends are tags it added in this edit (from GET /mentions, mention-ids.ts).
 *        → 200 { post }   the post as the feed now shows it
 * DELETE /posts/:id                    → 200 { deleted: true }   (author or organization admin)
 * POST   /posts/:id/restore            → 200 { restored: true }  (the website's "Undo" after deleting)
 * POST   /posts/:id/save { saved }     → 200 { saved }
 * POST   /posts/:id/hide { hidden }    → 200 { hidden }          (not on the member's own posts)
 * POST   /posts/:id/mute { muted }     → 200 { muted, target: 'member' | 'organization' }   mutes the organization of
 *        an organization post, otherwise the author; their posts leave the member's feed and they are not told.
 * GET    /posts/saved                  → 200 { posts }   the website's Saved posts page: the latest 50, newest first
 *
 * Unfollow and Report need no route of their own: POST /network/actions { action: 'unfollow', targetId } and
 * POST /reports, as the website's menu does.
 *
 * Errors: 400 invalid_request, 403 content_blocked (the safety filter on an edit), 403 not_permitted (not yours to
 * edit, delete or restore; hiding or muting your own post), 404 not_found (a post the member can't see). Never 401.
 */
type FeedQueries = Pick<ReturnType<typeof createFeedQueries>, 'getPostById' | 'getSavedPosts'>

export type MobilePostMenuDependencies = {
  feedQueriesFor: (user: AwsVerifiedUser) => FeedQueries
  videos: MobileVideoUrls
  /** POST /posts without an `action`: publish a new post (create-post.ts createFromBody). */
  createPost: (user: AwsVerifiedUser, body: unknown) => Promise<Response>
  /** The website's feed service (features/feed/service.ts), each for the actor id given. */
  service: {
    updatePost: (actorId: string, postId: string, update: { body: string; mentionProfileIds: string[]; organizationMentionIds: string[]; audience?: PostAudience }) => Promise<unknown>
    deletePost: (actorId: string, postId: string) => Promise<unknown>
    restoreDeletedPost: (actorId: string, postId: string) => Promise<unknown>
    setSaved: (actorId: string, postId: string, saved: boolean) => Promise<unknown>
    setHidden: (actorId: string, postId: string, hidden: boolean) => Promise<unknown>
  }
  /** The website's mutes (features/signals/repository.ts). */
  mutes: {
    muteProfile: (viewerId: string, profileId: string) => Promise<unknown>
    muteOrganization: (viewerId: string, companyId: string) => Promise<unknown>
    unmuteTarget: (viewerId: string, target: { profileId?: string; companyId?: string }) => Promise<unknown>
  }
  assessText: (texts: string[]) => AutomatedModerationAssessment
  moderationBlockMessage: () => string
  flagForReview: (targetType: 'post', targetId: string, assessment: AutomatedModerationAssessment) => Promise<void>
}

const POST_UNAVAILABLE = 'This post isn’t available.'
const uuid = z.string().uuid()
const savedBody = z.object({ saved: z.boolean() }).strict()
const hiddenBody = z.object({ hidden: z.boolean() }).strict()
const mutedBody = z.object({ muted: z.boolean() }).strict()
const editShape = z.object({
  action: z.literal('edit'),
  postId: z.unknown(),
  body: z.unknown(),
  audience: z.unknown().optional(),
  mentionProfileIds: z.unknown().optional(),
  organizationMentionIds: z.unknown().optional(),
}).strict()

function errorCode(error: unknown) {
  return error instanceof Error ? error.message : ''
}

/** The website's editor keeps a tag while "@<name>" is still in the text (edit-post-dialog.tsx). */
export function keptMentions(post: FeedPost, text: string) {
  return {
    mentionProfileIds: (post.mentions ?? []).filter((mention) => text.includes(`@${mention.fullName}`)).map((mention) => mention.profileId),
    organizationMentionIds: (post.organizationMentions ?? []).filter((mention) => text.includes(`@${mention.name}`)).map((mention) => mention.companyId),
  }
}

export function createMobilePostMenu(deps: MobilePostMenuDependencies) {
  async function mobilePost(user: AwsVerifiedUser, postId: string): Promise<MobilePost | null> {
    const post = await deps.feedQueriesFor(user).getPostById(postId)
    if (!post) return null
    const [mobile] = await toMobilePosts([post], deps.videos)
    return mobile ?? null
  }

  async function edit(user: AwsVerifiedUser, input: unknown) {
    const shape = editShape.safeParse(input)
    if (!shape.success) return mobileError(400, 'invalid_request', 'Write something before saving.')
    const { postId } = shape.data
    if (typeof postId !== 'string' || !uuid.safeParse(postId).success) return mobileError(404, 'not_found', POST_UNAVAILABLE)
    const parsed = updatePostInputSchema.safeParse({
      postId,
      body: shape.data.body,
      audience: shape.data.audience,
      mentionProfileIds: shape.data.mentionProfileIds,
      organizationMentionIds: shape.data.organizationMentionIds,
    })
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return mobileError(400, 'invalid_request', issue?.path[0] === 'body' ? issue.message : mentionIssueMessage(parsed.error.issues) ?? 'Choose who can see the post again.')
    }
    // The website checks the text before anything else, and stores nothing it refuses.
    const moderation = parsed.data.body ? deps.assessText([parsed.data.body]) : null
    if (moderation?.decision === 'block') return mobileError(403, 'content_blocked', deps.moderationBlockMessage())

    const queries = deps.feedQueriesFor(user)
    const post = await queries.getPostById(postId)
    if (!post) return mobileError(404, 'not_found', POST_UNAVAILABLE)
    // Batch 6: the tags still in the text, and the ones the app added, by the website's limits.
    const mentions = mergedMentions(keptMentions(post, parsed.data.body), parsed.data)
    const tooMany = mentionLimitMessage(mentions)
    if (tooMany) return mobileError(400, 'invalid_request', tooMany)
    try {
      await deps.service.updatePost(user.id, postId, {
        body: parsed.data.body,
        ...mentions,
        ...(parsed.data.audience ? { audience: parsed.data.audience } : {}),
      })
    } catch (error) {
      const code = errorCode(error)
      if (code === 'feed_post_edit_forbidden') return mobileError(403, 'not_permitted', 'You can no longer edit this post. Only its author and the organization admins can change it.')
      if (code === 'feed_post_body_required') return mobileError(400, 'invalid_request', 'Write something before saving.')
      if (code === 'feed_post_body_too_long') return mobileError(400, 'invalid_request', `Keep your thoughts to ${REPOST_COMMENTARY_MAX.toLocaleString('en')} characters or fewer.`)
      if (code === 'feed_interaction_unavailable') return mobileError(404, 'not_found', POST_UNAVAILABLE)
      throw error
    }
    if (moderation) await deps.flagForReview('post', postId, moderation)
    const updated = await mobilePost(user, postId)
    if (!updated) return mobileError(404, 'not_found', POST_UNAVAILABLE)
    return mobileJson({ post: updated })
  }

  async function readBody<T>(request: Request, schema: z.ZodType<T>, message: string): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
    const body = await readMobileJsonBody(request)
    if (!body.ok) return body
    const parsed = schema.safeParse(body.body)
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, response: mobileError(400, 'invalid_request', message) }
  }

  return {
    /** POST /api/mobile/v1/posts: a new post, or { action: 'edit', ... } an edit. */
    async posts(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request, MOBILE_POST_BODY_MAX_BYTES)
      if (!body.ok) return body.response
      const action = body.body && typeof body.body === 'object' && 'action' in body.body ? (body.body as { action: unknown }).action : undefined
      if (action === undefined) return deps.createPost(user, body.body)
      if (action === 'edit') return edit(user, body.body)
      return mobileError(400, 'invalid_request', 'Unknown post action.')
    },

    /** DELETE /api/mobile/v1/posts/:id */
    async remove(user: AwsVerifiedUser, postId: string) {
      if (!uuid.safeParse(postId).success) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      try {
        await deps.service.deletePost(user.id, postId)
      } catch (error) {
        const code = errorCode(error)
        if (code === 'feed_post_delete_forbidden') return mobileError(403, 'not_permitted', 'We could not delete this post.')
        if (code === 'feed_interaction_unavailable') return mobileError(404, 'not_found', POST_UNAVAILABLE)
        throw error
      }
      return mobileJson({ deleted: true })
    },

    /** POST /api/mobile/v1/posts/:id/restore */
    async restore(user: AwsVerifiedUser, postId: string) {
      if (!uuid.safeParse(postId).success) return mobileError(404, 'not_found', 'This post can no longer be restored.')
      try {
        await deps.service.restoreDeletedPost(user.id, postId)
      } catch (error) {
        const code = errorCode(error)
        if (code === 'feed_post_restore_organization_forbidden') {
          return mobileError(403, 'not_permitted', 'This post was published as an organization you no longer post for, so it cannot be restored. Ask an organization admin for a content role first.')
        }
        if (code === 'feed_post_restore_unavailable' || code === 'feed_interaction_unavailable') return mobileError(404, 'not_found', 'This post can no longer be restored.')
        throw error
      }
      return mobileJson({ restored: true })
    },

    /** POST /api/mobile/v1/posts/:id/save { saved } */
    async save(user: AwsVerifiedUser, postId: string, request: Request) {
      if (!uuid.safeParse(postId).success) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      const body = await readBody(request, savedBody, 'Invalid post.')
      if (!body.ok) return body.response
      try {
        await deps.service.setSaved(user.id, postId, body.data.saved)
      } catch (error) {
        if (errorCode(error) === 'feed_interaction_unavailable') return mobileError(404, 'not_found', POST_UNAVAILABLE)
        throw error
      }
      return mobileJson({ saved: body.data.saved })
    },

    /** POST /api/mobile/v1/posts/:id/hide { hidden } */
    async hide(user: AwsVerifiedUser, postId: string, request: Request) {
      if (!uuid.safeParse(postId).success) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      const body = await readBody(request, hiddenBody, 'Invalid post.')
      if (!body.ok) return body.response
      try {
        await deps.service.setHidden(user.id, postId, body.data.hidden)
      } catch (error) {
        const code = errorCode(error)
        if (code === 'feed_hide_own_post') return mobileError(403, 'not_permitted', 'You cannot hide your own post. Delete it instead if you no longer want it shown.')
        if (code === 'feed_interaction_unavailable') return mobileError(404, 'not_found', POST_UNAVAILABLE)
        throw error
      }
      return mobileJson({ hidden: body.data.hidden })
    },

    /** POST /api/mobile/v1/posts/:id/mute { muted } */
    async mute(user: AwsVerifiedUser, postId: string, request: Request) {
      if (!uuid.safeParse(postId).success) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      const body = await readBody(request, mutedBody, 'Invalid post.')
      if (!body.ok) return body.response
      // Muting starts from a post the member can see (the website's card); mutes don't hide a post's own page.
      const post = await deps.feedQueriesFor(user).getPostById(postId)
      if (!post) return mobileError(404, 'not_found', POST_UNAVAILABLE)
      // The website's menu offers Mute only on posts that are not the member's own to manage.
      if (post.viewerOwns || post.viewerCanDelete) return mobileError(403, 'not_permitted', 'You can’t mute your own post.')
      const companyId = post.organization?.id
      if (body.data.muted) {
        if (companyId) await deps.mutes.muteOrganization(user.id, companyId)
        else await deps.mutes.muteProfile(user.id, post.author.id)
      } else {
        await deps.mutes.unmuteTarget(user.id, companyId ? { companyId } : { profileId: post.author.id })
      }
      return mobileJson({ muted: body.data.muted, target: companyId ? 'organization' : 'member' })
    },

    /** GET /api/mobile/v1/posts/saved */
    async saved(user: AwsVerifiedUser) {
      const posts = await deps.feedQueriesFor(user).getSavedPosts()
      return mobileJson({ posts: await toMobilePosts(posts, deps.videos) })
    },
  }
}
