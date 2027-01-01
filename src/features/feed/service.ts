import { randomUUID } from 'node:crypto'
import { canPostAsOrganization, type AccessContext } from '@/features/access/policy'
import { getAccessContext } from '@/features/access/server'
import { withTransaction as databaseTransaction } from '@/lib/db/client'
import { resolveFeedMediaUrls } from './media'
import { postPermissions } from './post-permissions'
import { REPOST_COMMENTARY_MAX } from './schemas'
import { extractHashtags } from '@/features/hashtags/parse'
import {
  createFeedRepositoryForClient,
  type FeedMediaInput,
  type FeedRepository,
  type PhotoTagInput,
} from './repository'
import { createFeedSocialWriterForClient, type FeedSocialWriter } from './social-writer'
import { roleDisplayLabel } from '@/features/roles/taxonomy'
import { createSocialActionQuotasForClient, type SocialActionQuotas } from '@/features/social/quotas'
import type { PostAudience, PostCategory, PostReactionType, ReactionDetailsPage, ReactionTargetType } from './types'
import { convertedVideoStoragePath, isConvertibleVideoMime } from './media-policy'

/** `quotas` (Round 14, 2.8) counts the member's posts, comments and reactions in the same transaction. */
type FeedTransaction = <T>(
  fn: (repository: FeedRepository, social?: FeedSocialWriter, quotas?: SocialActionQuotas) => Promise<T>,
) => Promise<T>

type StandardPostInput = {
  id?: string
  category: PostCategory
  body: string
  media?: FeedMediaInput[]
  mentionProfileIds?: string[]
  /** Organizations tagged with @ in the text (round 9B). */
  organizationMentionIds?: string[]
  /** Members tagged in the uploaded photos, keyed by storage path (round 9B). */
  photoTags?: PhotoTagInput[]
  /** Publish as this organization; the actor must be allowed to post for it. */
  companyId?: string
  /** Publish inside this community group; the actor must be an active member. */
  groupId?: string
  /** Who can see the post (round F). Group posts are always members only; missing means members only. */
  audience?: PostAudience
  /**
   * Round I (I1): a job shared to the feed from the organization page. The job share rules (features/jobs/share)
   * already allowed it (the organization's hiring roles, or a platform administrator), so the organization posting
   * roles are not checked again. Only server code sets this; no form or action passes it through.
   */
  organizationJobShare?: true
}

type UpdatePostInput = {
  body: string
  mentionProfileIds?: string[]
  organizationMentionIds?: string[]
  /** A new audience; left out keeps the current one. Ignored for group posts and reposts. */
  audience?: PostAudience
}

/** Group posts never leave their community; everything else keeps the author's choice (members only if unset). */
function audienceFor(post: { groupId?: string; audience?: PostAudience }): PostAudience {
  return post.groupId ? 'members' : post.audience ?? 'members'
}

type PollPostInput = Omit<StandardPostInput, 'id' | 'media'> & {
  pollOptions: string[]
}

type RepostInput = {
  body?: string
  mentionProfileIds?: string[]
  organizationMentionIds?: string[]
}

type ReactionDetailsRequest = {
  targetType: ReactionTargetType
  targetId: string
  reaction?: PostReactionType
  cursor?: string
  limit: number
}

type FeedInvalidationEventType =
  | 'feed.post_created'
  | 'feed.post_reaction_changed'
  | 'feed.post_comments_changed'
  | 'feed.post_reposted'

function serviceError(code: string): never {
  throw new Error(code)
}

function occurredAt() {
  return new Date().toISOString()
}

async function assertMemberReady(repository: FeedRepository, profileId: string) {
  if (!await repository.isMemberReady(profileId)) serviceError('feed_interaction_unavailable')
}

async function assertInteractablePost(repository: FeedRepository, viewerProfileId: string, postId: string) {
  const post = await repository.getInteractablePost({ viewerProfileId, postId })
  if (!post) serviceError('feed_interaction_unavailable')
  return post
}

async function assertOwnedComment(repository: FeedRepository, actorId: string, commentId: string) {
  const comment = await repository.getCommentForInteraction(actorId, commentId)
  if (!comment) serviceError('feed_interaction_unavailable')
  if (comment.authorId !== actorId) serviceError('feed_comment_mutation_forbidden')
  return comment
}

function normalizePollOptions(options: string[]) {
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const rawOption of options) {
    const option = rawOption.trim()
    if (option.length < 1 || option.length > 120) continue
    const key = option.toLocaleLowerCase('en')
    if (seen.has(key)) continue
    seen.add(key)
    normalized.push(option)
  }
  if (normalized.length < 2 || normalized.length > 6) serviceError('feed_poll_options_invalid')
  return normalized
}

async function enqueueFeedInvalidation(
  social: FeedSocialWriter | undefined,
  eventType: FeedInvalidationEventType,
  actorId: string,
  postId: string,
) {
  if (!social) return
  switch (eventType) {
    case 'feed.post_created':
      await social.enqueue({
        id: randomUUID(),
        aggregateType: 'post',
        aggregateId: postId,
        eventType: 'feed.post_created',
        schemaVersion: 1,
        occurredAt: occurredAt(),
        payload: { eventType: 'feed.post_created', actorId, postId },
      })
      return
    case 'feed.post_reaction_changed':
      await social.enqueue({
        id: randomUUID(),
        aggregateType: 'post',
        aggregateId: postId,
        eventType: 'feed.post_reaction_changed',
        schemaVersion: 1,
        occurredAt: occurredAt(),
        payload: { eventType: 'feed.post_reaction_changed', actorId, postId },
      })
      return
    case 'feed.post_comments_changed':
      await social.enqueue({
        id: randomUUID(),
        aggregateType: 'post',
        aggregateId: postId,
        eventType: 'feed.post_comments_changed',
        schemaVersion: 1,
        occurredAt: occurredAt(),
        payload: { eventType: 'feed.post_comments_changed', actorId, postId },
      })
      return
    case 'feed.post_reposted':
      await social.enqueue({
        id: randomUUID(),
        aggregateType: 'post',
        aggregateId: postId,
        eventType: 'feed.post_reposted',
        schemaVersion: 1,
        occurredAt: occurredAt(),
        payload: { eventType: 'feed.post_reposted', actorId, postId },
      })
  }
}

async function notifyPostMentions(
  social: FeedSocialWriter | undefined,
  actorId: string,
  postId: string,
  recipients: string[],
) {
  if (!social) return
  for (const targetId of recipients) {
    const eventId = randomUUID()
    await social.upsertNotification({
      recipientId: targetId,
      actorId,
      type: 'post_mention',
      postId,
      dedupeKey: `post-mention:${postId}:${targetId}`,
    })
    await social.enqueue({
      id: eventId,
      aggregateType: 'post',
      aggregateId: postId,
      eventType: 'post.mentioned',
      schemaVersion: 1,
      occurredAt: occurredAt(),
      payload: { eventType: 'post.mentioned', actorId, targetId, postId },
    })
  }
}

async function notifyCommentMentions(
  social: FeedSocialWriter | undefined,
  actorId: string,
  postId: string,
  commentId: string,
  recipients: string[],
) {
  if (!social) return
  for (const targetId of recipients) {
    const eventId = randomUUID()
    await social.upsertNotification({
      recipientId: targetId,
      actorId,
      type: 'comment_mention',
      postId,
      commentId,
      dedupeKey: `comment-mention:${commentId}:${targetId}`,
    })
    await social.enqueue({
      id: eventId,
      aggregateType: 'comment',
      aggregateId: commentId,
      eventType: 'comment.mentioned',
      schemaVersion: 1,
      occurredAt: occurredAt(),
      payload: { eventType: 'comment.mentioned', actorId, targetId, postId, commentId },
    })
  }
}

/** Owners/administrators of each tagged organization, except the member who tagged it. */
async function notifyOrganizationMentions(
  repository: FeedRepository,
  social: FeedSocialWriter | undefined,
  actorId: string,
  target: { postId: string; commentId?: string },
  companyIds: string[],
) {
  if (!social || !companyIds.length) return
  const adminsByCompany = await repository.listOrganizationAdminIds(companyIds)
  for (const companyId of companyIds) {
    for (const recipientId of adminsByCompany.get(companyId) ?? []) {
      if (recipientId === actorId) continue
      await social.upsertNotification({
        recipientId,
        actorId,
        type: 'organization_mention',
        postId: target.postId,
        ...(target.commentId ? { commentId: target.commentId } : {}),
        companyId,
        dedupeKey: `organization-mention:${target.commentId ?? target.postId}:${companyId}:${recipientId}`,
      })
    }
  }
}

/** Each member tagged in a photo hears about it once per post. */
async function notifyPhotoTags(
  social: FeedSocialWriter | undefined,
  actorId: string,
  postId: string,
  tags: Array<{ mediaId: string; profileId: string }>,
) {
  if (!social) return
  const recipients = new Set(tags.map((tag) => tag.profileId))
  for (const recipientId of recipients) {
    if (recipientId === actorId) continue
    await social.upsertNotification({
      recipientId,
      actorId,
      type: 'photo_tag',
      postId,
      dedupeKey: `photo-tag:${postId}:${recipientId}`,
    })
  }
}

/** Group admins and owners hear about every new post in their group. */
async function notifyGroupPost(
  repository: FeedRepository,
  social: FeedSocialWriter | undefined,
  actorId: string,
  groupId: string,
  postId: string,
) {
  if (!social) return
  for (const recipientId of await repository.listGroupAdminIds(groupId)) {
    if (recipientId === actorId) continue
    await social.upsertNotification({
      recipientId,
      actorId,
      type: 'group_post',
      postId,
      groupId,
      dedupeKey: `group-post:${postId}:${recipientId}`,
    })
  }
}

/**
 * What the post stores for one checked upload. An iPhone video (MOV, only accepted while feed video conversion is on)
 * is stored as the MP4 it is being converted to, and its reserved conversion joins the queue in the same transaction:
 * the post shows "being prepared" until the MP4 is ready and checked.
 */
async function storedPostMedia(repository: FeedRepository, actorId: string, postId: string, media: FeedMediaInput): Promise<FeedMediaInput> {
  if (!isConvertibleVideoMime(media.mimeType)) return media
  const converted = convertedVideoStoragePath(media.storagePath)
  if (!converted) serviceError('feed_media_reference_invalid')
  if (!await repository.queueVideoConversion(actorId, postId, media.storagePath)) serviceError('feed_video_conversion_unavailable')
  return { ...media, storagePath: converted, mimeType: 'video/mp4' }
}

/** The actor must be an active member of a live group to post in it. */
async function assertCanPostInGroup(repository: FeedRepository, actorId: string, groupId: string) {
  const group = await repository.getGroupPostingAccess(actorId, groupId)
  if (!group || group.archived) serviceError('feed_group_unavailable')
  if (!group.memberRole) serviceError('feed_group_post_forbidden')
  return group
}

export function createFeedService(input: {
  withTransaction: FeedTransaction
  createId?: () => string
  resolveMediaUrls?: (paths: string[]) => Promise<Map<string, string>>
  /** Roles and memberships, for posting as an organization. */
  loadAccessContext?: (profileId: string) => Promise<AccessContext>
}) {
  const createId = input.createId ?? randomUUID
  const resolveMediaUrls = input.resolveMediaUrls ?? resolveFeedMediaUrls
  const loadAccessContext = input.loadAccessContext ?? getAccessContext

  async function assertCanPostAsOrganization(actorId: string, companyId: string) {
    const access = await loadAccessContext(actorId)
    if (!canPostAsOrganization(access, companyId)) serviceError('feed_organization_post_forbidden')
  }

  /** Personal posts never need the access context: only their author may change them. */
  async function permissionsFor(actorId: string, post: { authorId: string; companyId: string | null }) {
    const access = post.companyId ? await loadAccessContext(actorId) : null
    return postPermissions(access, actorId, post)
  }

  async function createStandardPost(actorId: string, post: StandardPostInput) {
    return input.withTransaction(async (repository, social, quotas) => {
      await assertMemberReady(repository, actorId)
      if (post.companyId && !post.organizationJobShare) await assertCanPostAsOrganization(actorId, post.companyId)
      if (post.groupId) await assertCanPostInGroup(repository, actorId, post.groupId)
      // Organization and group posts count against the member who publishes them.
      await quotas?.consume({ profileId: actorId, action: 'post' })
      const id = post.id ?? createId()
      const body = post.body.trim()
      await repository.insertStandardPost({
        id,
        authorId: actorId,
        category: post.category,
        body,
        audience: audienceFor(post),
        ...(post.companyId ? { companyId: post.companyId } : {}),
        ...(post.groupId ? { groupId: post.groupId } : {}),
      })
      for (const media of post.media ?? []) await repository.insertPostMedia(id, await storedPostMedia(repository, actorId, id, media))
      const mentions = post.mentionProfileIds?.length
        ? await repository.insertPostMentions(actorId, id, post.mentionProfileIds)
        : []
      await notifyPostMentions(social, actorId, id, mentions)
      await storeTagsForNewPost(repository, social, actorId, id, body, post)
      await enqueueFeedInvalidation(social, 'feed.post_created', actorId, id)
      return id
    })
  }

  /** Organization tags, hashtags, photo tags and group-admin notices for a freshly created post. */
  async function storeTagsForNewPost(
    repository: FeedRepository,
    social: FeedSocialWriter | undefined,
    actorId: string,
    postId: string,
    body: string,
    post: Pick<StandardPostInput, 'organizationMentionIds' | 'photoTags' | 'groupId'>,
  ) {
    const organizations = post.organizationMentionIds?.length
      ? await repository.insertOrganizationMentions(actorId, { postId }, post.organizationMentionIds)
      : []
    await notifyOrganizationMentions(repository, social, actorId, { postId }, organizations)
    const hashtags = extractHashtags(body)
    if (hashtags.length) await repository.replacePostHashtags(postId, hashtags)
    const photoTags = post.photoTags?.length
      ? await repository.insertPhotoTags(actorId, postId, post.photoTags)
      : []
    await notifyPhotoTags(social, actorId, postId, photoTags)
    if (post.groupId) await notifyGroupPost(repository, social, actorId, post.groupId, postId)
  }

  async function assertPendingMediaDiscardable(actorId: string, storagePath: string) {
    return input.withTransaction(async (repository) => {
      await assertMemberReady(repository, actorId)
      if (await repository.isPostMediaAttached(storagePath)) serviceError('feed_media_delete_forbidden')
      return true
    })
  }

  async function createPollPost(actorId: string, post: PollPostInput) {
    return input.withTransaction(async (repository, social, quotas) => {
      await assertMemberReady(repository, actorId)
      if (post.companyId) await assertCanPostAsOrganization(actorId, post.companyId)
      if (post.groupId) await assertCanPostInGroup(repository, actorId, post.groupId)
      const options = normalizePollOptions(post.pollOptions)
      await quotas?.consume({ profileId: actorId, action: 'post' })
      const id = createId()
      const body = post.body.trim()
      await repository.insertPollPost({
        id,
        authorId: actorId,
        category: post.category,
        body,
        audience: audienceFor(post),
        ...(post.companyId ? { companyId: post.companyId } : {}),
        ...(post.groupId ? { groupId: post.groupId } : {}),
      })
      for (const [position, label] of options.entries()) await repository.insertPollOption(id, label, position)
      const mentions = post.mentionProfileIds?.length
        ? await repository.insertPostMentions(actorId, id, post.mentionProfileIds)
        : []
      await notifyPostMentions(social, actorId, id, mentions)
      await storeTagsForNewPost(repository, social, actorId, id, body, post)
      await enqueueFeedInvalidation(social, 'feed.post_created', actorId, id)
      return id
    })
  }

  async function repostPost(actorId: string, sourcePostId: string, repost: RepostInput = {}) {
    return input.withTransaction(async (repository, social, quotas) => {
      const source = await assertInteractablePost(repository, actorId, sourcePostId)
      if (source.postType === 'repost') serviceError('feed_repost_source_unavailable')
      await quotas?.consume({ profileId: actorId, action: 'post' })
      const id = createId()
      const commentary = repost.body?.trim() ?? ''
      await repository.insertRepost(commentary
        ? { id, authorId: actorId, sourcePostId, body: commentary }
        : { id, authorId: actorId, sourcePostId })
      if (commentary && repost.mentionProfileIds?.length) {
        const mentions = await repository.insertPostMentions(actorId, id, repost.mentionProfileIds)
        await notifyPostMentions(social, actorId, id, mentions)
      }
      if (commentary) {
        if (repost.organizationMentionIds?.length) {
          const organizations = await repository.insertOrganizationMentions(actorId, { postId: id }, repost.organizationMentionIds)
          await notifyOrganizationMentions(repository, social, actorId, { postId: id }, organizations)
        }
        const hashtags = extractHashtags(commentary)
        if (hashtags.length) await repository.replacePostHashtags(id, hashtags)
      }
      await enqueueFeedInvalidation(social, 'feed.post_reposted', actorId, id)
      return id
    })
  }

  async function setHidden(actorId: string, postId: string, hidden: boolean) {
    return input.withTransaction(async (repository) => {
      if (hidden) {
        const post = await assertInteractablePost(repository, actorId, postId)
        if (post.authorId === actorId) serviceError('feed_hide_own_post')
      } else {
        await assertMemberReady(repository, actorId)
      }
      await repository.setHidden(actorId, postId, hidden)
      return true
    })
  }

  /** Shows a hidden post in the member's feed again. Idempotent: false when it was not hidden. */
  async function unhidePost(actorId: string, postId: string) {
    return input.withTransaction(async (repository) => {
      await assertMemberReady(repository, actorId)
      return repository.deleteHide(actorId, postId)
    })
  }

  async function deletePost(actorId: string, postId: string) {
    return input.withTransaction(async (repository) => {
      await assertMemberReady(repository, actorId)
      if (await repository.deleteOwnPost(actorId, postId)) return true
      // Not the author: organization admins may remove posts published as their organization.
      const post = await repository.getPostForManagement(postId)
      if (!post?.companyId) serviceError('feed_post_delete_forbidden')
      const permissions = await permissionsFor(actorId, post)
      if (!permissions.canDelete) serviceError('feed_post_delete_forbidden')
      if (!await repository.deleteOrganizationPost(actorId, postId, post.companyId)) serviceError('feed_post_delete_forbidden')
      return true
    })
  }

  async function updatePost(actorId: string, postId: string, update: UpdatePostInput) {
    return input.withTransaction(async (repository, social) => {
      await assertMemberReady(repository, actorId)
      const post = await repository.getPostForManagement(postId)
      if (!post) serviceError('feed_interaction_unavailable')
      const permissions = await permissionsFor(actorId, post)
      if (!permissions.canEdit) serviceError('feed_post_edit_forbidden')
      const body = update.body.trim()
      // Reposts may drop their commentary; standard posts and polls always keep text.
      if (!body && post.postType !== 'repost') serviceError('feed_post_body_required')
      if (post.postType === 'repost' && body.length > REPOST_COMMENTARY_MAX) serviceError('feed_post_body_too_long')
      if (!await repository.updatePostBody(postId, body)) serviceError('feed_interaction_unavailable')
      // Reposts follow their original's audience and group posts stay in their community.
      if (update.audience && post.postType !== 'repost' && !post.groupId) await repository.updatePostAudience(postId, update.audience)
      const mentions = await repository.replacePostMentions(actorId, postId, body ? update.mentionProfileIds ?? [] : [])
      await notifyPostMentions(social, actorId, postId, mentions.newlyIntroducedProfileIds)
      const organizations = await repository.replaceOrganizationMentions(actorId, { postId }, body ? update.organizationMentionIds ?? [] : [])
      await notifyOrganizationMentions(repository, social, actorId, { postId }, organizations)
      await repository.replacePostHashtags(postId, extractHashtags(body))
      return { id: postId, postType: post.postType }
    })
  }

  async function restoreDeletedPost(actorId: string, postId: string) {
    return input.withTransaction(async (repository) => {
      await assertMemberReady(repository, actorId)
      const companyId = await repository.getRestorablePostCompanyId(actorId, postId)
      if (companyId && !canPostAsOrganization(await loadAccessContext(actorId), companyId)) {
        serviceError('feed_post_restore_organization_forbidden')
      }
      if (!await repository.restoreOwnDeletedPost(actorId, postId)) {
        serviceError('feed_post_restore_unavailable')
      }
      return true
    })
  }

  async function getReactionDetails(actorId: string, request: ReactionDetailsRequest): Promise<ReactionDetailsPage> {
    const page = await input.withTransaction(async (repository) => {
      await assertMemberReady(repository, actorId)
      if (request.targetType === 'post') {
        await assertInteractablePost(repository, actorId, request.targetId)
      } else {
        const comment = await repository.getCommentForInteraction(actorId, request.targetId)
        if (!comment) serviceError('feed_interaction_unavailable')
      }
      return repository.listReactionDetails({ viewerProfileId: actorId, ...request })
    })

    const avatarPaths = [...new Set(page.rows.flatMap((row) => row.avatar_path ? [row.avatar_path] : []))]
    const signedUrls = await resolveMediaUrls(avatarPaths)
    return {
      reactors: page.rows.flatMap((row) => row.slug ? [{
        id: row.profile_id,
        slug: row.slug,
        fullName: row.full_name,
        avatarPath: row.avatar_path,
        avatarUrl: row.avatar_path ? signedUrls.get(row.avatar_path) ?? null : null,
        headline: row.headline,
        rank: roleDisplayLabel({ roleKey: row.role_key, otherText: row.role_other_text, legacyText: row.rank }),
        currentCompany: row.current_company,
        reaction: row.reaction_type,
        reactedAt: row.reacted_at,
      }] : []),
      nextCursor: page.nextCursor,
    }
  }

  async function setPostReaction(actorId: string, postId: string, reaction: PostReactionType | null) {
    return input.withTransaction(async (repository, social, quotas) => {
      const post = await assertInteractablePost(repository, actorId, postId)
      // Every set or change counts; removing a reaction is never limited.
      if (reaction) await quotas?.consume({ profileId: actorId, action: 'reaction' })
      await repository.setPostReaction(actorId, postId, reaction)
      await enqueueFeedInvalidation(social, 'feed.post_reaction_changed', actorId, postId)
      if (!social || post.authorId === actorId) return true
      const dedupeKey = `post-reaction:${postId}:${actorId}`
      if (!reaction) {
        await social.deleteNotification(post.authorId, dedupeKey)
        return true
      }
      await social.upsertNotification({
        recipientId: post.authorId,
        actorId,
        type: 'post_reaction',
        postId,
        reactionType: reaction,
        dedupeKey,
      })
      await social.enqueue({
        id: randomUUID(),
        aggregateType: 'post',
        aggregateId: postId,
        eventType: 'post.reacted',
        schemaVersion: 1,
        occurredAt: occurredAt(),
        payload: { eventType: 'post.reacted', actorId, targetId: post.authorId, postId, reactionType: reaction },
      })
      return true
    })
  }

  async function setLiked(actorId: string, postId: string, liked: boolean) {
    return input.withTransaction(async (repository, social, quotas) => {
      await assertInteractablePost(repository, actorId, postId)
      if (liked) await quotas?.consume({ profileId: actorId, action: 'reaction' })
      await repository.setLiked(actorId, postId, liked)
      await enqueueFeedInvalidation(social, 'feed.post_reaction_changed', actorId, postId)
      return true
    })
  }

  async function setSaved(actorId: string, postId: string, saved: boolean) {
    return input.withTransaction(async (repository) => {
      await assertInteractablePost(repository, actorId, postId)
      await repository.setSaved(actorId, postId, saved)
      return true
    })
  }

  async function addComment(
    actorId: string,
    postId: string,
    body: string,
    parentCommentId: string | null = null,
    mentionProfileIds: string[] = [],
    organizationMentionIds: string[] = [],
  ) {
    return input.withTransaction(async (repository, social, quotas) => {
      const post = await assertInteractablePost(repository, actorId, postId)
      let normalizedParentId: string | null = null
      let replyRecipientId: string | null = null
      let replyToCommentId: string | null = null
      let directReplyRecipientId: string | null = null
      if (parentCommentId) {
        const parent = await repository.getCommentForInteraction(actorId, parentCommentId)
        if (!parent || parent.postId !== postId) serviceError('feed_comment_parent_unavailable')
        normalizedParentId = parent.rootParentId
        const root = parent.rootParentId === parent.id
          ? parent
          : await repository.getCommentForInteraction(actorId, parent.rootParentId)
        if (!root || root.postId !== postId) serviceError('feed_comment_parent_unavailable')
        replyRecipientId = root.authorId
        if (parent.id !== root.id) {
          // A reply to a reply stays in the same thread but remembers who it answers.
          replyToCommentId = parent.id
          directReplyRecipientId = parent.authorId
        }
      }
      await quotas?.consume({ profileId: actorId, action: 'comment' })
      const commentId = replyToCommentId
        ? await repository.addComment(actorId, postId, body.trim(), normalizedParentId, replyToCommentId)
        : await repository.addComment(actorId, postId, body.trim(), normalizedParentId)
      const mentions = mentionProfileIds.length
        ? await repository.insertCommentMentions(actorId, commentId, mentionProfileIds)
        : []

      if (social && normalizedParentId && replyRecipientId && replyRecipientId !== actorId) {
        await social.upsertNotification({
          recipientId: replyRecipientId,
          actorId,
          type: 'comment_reply',
          postId,
          commentId,
          dedupeKey: `comment-reply:${commentId}`,
        })
        await social.enqueue({
          id: randomUUID(),
          aggregateType: 'comment',
          aggregateId: commentId,
          eventType: 'comment.replied',
          schemaVersion: 1,
          occurredAt: occurredAt(),
          payload: { eventType: 'comment.replied', actorId, targetId: replyRecipientId, postId, commentId, parentCommentId: normalizedParentId },
        })
      }
      if (
        social
        && normalizedParentId
        && directReplyRecipientId
        && directReplyRecipientId !== actorId
        && directReplyRecipientId !== replyRecipientId
      ) {
        await social.upsertNotification({
          recipientId: directReplyRecipientId,
          actorId,
          type: 'comment_reply',
          postId,
          commentId,
          dedupeKey: `comment-reply:${commentId}`,
        })
        await social.enqueue({
          id: randomUUID(),
          aggregateType: 'comment',
          aggregateId: commentId,
          eventType: 'comment.replied',
          schemaVersion: 1,
          occurredAt: occurredAt(),
          payload: { eventType: 'comment.replied', actorId, targetId: directReplyRecipientId, postId, commentId, parentCommentId: normalizedParentId },
        })
      }
      if (social && !normalizedParentId && post.authorId !== actorId) {
        await social.upsertNotification({
          recipientId: post.authorId,
          actorId,
          type: 'post_comment',
          postId,
          commentId,
          dedupeKey: `post-comment:${commentId}`,
        })
        await social.enqueue({
          id: randomUUID(),
          aggregateType: 'post',
          aggregateId: postId,
          eventType: 'post.commented',
          schemaVersion: 1,
          occurredAt: occurredAt(),
          payload: { eventType: 'post.commented', actorId, targetId: post.authorId, postId, commentId },
        })
      }

      await notifyCommentMentions(social, actorId, postId, commentId, mentions)
      if (organizationMentionIds.length) {
        const organizations = await repository.insertOrganizationMentions(actorId, { commentId }, organizationMentionIds)
        await notifyOrganizationMentions(repository, social, actorId, { postId, commentId }, organizations)
      }
      await enqueueFeedInvalidation(social, 'feed.post_comments_changed', actorId, postId)
      return commentId
    })
  }

  async function updateComment(
    actorId: string,
    commentId: string,
    body: string,
    mentionProfileIds: string[] = [],
    organizationMentionIds: string[] = [],
  ) {
    return input.withTransaction(async (repository, social) => {
      await assertOwnedComment(repository, actorId, commentId)
      const updated = await repository.updateOwnCommentWithinEditWindow(actorId, commentId, body.trim())
      if (!updated) serviceError('feed_comment_edit_expired')
      const mentions = await repository.replaceCommentMentions(actorId, commentId, mentionProfileIds)
      await notifyCommentMentions(social, actorId, updated.postId, commentId, mentions.newlyIntroducedProfileIds)
      const organizations = await repository.replaceOrganizationMentions(actorId, { commentId }, organizationMentionIds)
      await notifyOrganizationMentions(repository, social, actorId, { postId: updated.postId, commentId }, organizations)
      return updated
    })
  }

  async function deleteComment(actorId: string, commentId: string) {
    return input.withTransaction(async (repository) => {
      await assertOwnedComment(repository, actorId, commentId)
      const deleted = await repository.softDeleteOwnComment(actorId, commentId)
      if (!deleted) serviceError('feed_interaction_unavailable')
      return deleted
    })
  }

  async function setCommentReaction(actorId: string, commentId: string, reaction: PostReactionType | null) {
    return input.withTransaction(async (repository, social, quotas) => {
      const comment = await repository.getCommentForInteraction(actorId, commentId)
      if (!comment) serviceError('feed_interaction_unavailable')
      if (reaction) await quotas?.consume({ profileId: actorId, action: 'reaction' })
      await repository.setCommentReaction(actorId, commentId, reaction)
      if (!social || comment.authorId === actorId) return true
      const dedupeKey = `comment-reaction:${commentId}:${actorId}`
      if (!reaction) {
        await social.deleteNotification(comment.authorId, dedupeKey)
        return true
      }
      await social.upsertNotification({
        recipientId: comment.authorId,
        actorId,
        type: 'comment_reaction',
        postId: comment.postId,
        commentId,
        reactionType: reaction,
        dedupeKey,
      })
      await social.enqueue({
        id: randomUUID(),
        aggregateType: 'comment',
        aggregateId: commentId,
        eventType: 'comment.reacted',
        schemaVersion: 1,
        occurredAt: occurredAt(),
        payload: {
          eventType: 'comment.reacted',
          actorId,
          targetId: comment.authorId,
          postId: comment.postId,
          commentId,
          reactionType: reaction,
        },
      })
      return true
    })
  }

  async function setPollVote(actorId: string, postId: string, optionId: string) {
    return input.withTransaction(async (repository) => {
      const post = await assertInteractablePost(repository, actorId, postId)
      if (post.postType !== 'poll') serviceError('feed_poll_option_unavailable')
      if (!await repository.pollOptionBelongsToPost(postId, optionId)) serviceError('feed_poll_option_unavailable')
      await repository.setPollVote(actorId, postId, optionId)
      return true
    })
  }

  return {
    createStandardPost,
    assertPendingMediaDiscardable,
    createPollPost,
    repostPost,
    deletePost,
    updatePost,
    restoreDeletedPost,
    getReactionDetails,
    setPostReaction,
    setLiked,
    setSaved,
    setHidden,
    unhidePost,
    addComment,
    updateComment,
    deleteComment,
    setCommentReaction,
    setPollVote,
  }
}

const productionService = createFeedService({
  withTransaction: (fn) => databaseTransaction((client) => fn(
    createFeedRepositoryForClient(client),
    createFeedSocialWriterForClient(client),
    createSocialActionQuotasForClient(client),
  )),
})

export const createStandardPostWithAurora = productionService.createStandardPost
export const assertPendingMediaDiscardableWithAurora = productionService.assertPendingMediaDiscardable
export const createPollPostWithAurora = productionService.createPollPost
export const repostPostWithAurora = productionService.repostPost
export const deletePostWithAurora = productionService.deletePost
export const updatePostWithAurora = productionService.updatePost
export const restoreDeletedPostWithAurora = productionService.restoreDeletedPost
export const loadReactionDetailsWithAurora = productionService.getReactionDetails
export const setPostReactionWithAurora = productionService.setPostReaction
export const setPostLikedWithAurora = productionService.setLiked
export const setPostSavedWithAurora = productionService.setSaved
export const setPostHiddenWithAurora = productionService.setHidden
export const unhidePostWithAurora = productionService.unhidePost
export const addPostCommentWithAurora = productionService.addComment
export const updateCommentWithAurora = productionService.updateComment
export const deleteCommentWithAurora = productionService.deleteComment
export const setCommentReactionWithAurora = productionService.setCommentReaction
export const setPollVoteWithAurora = productionService.setPollVote
