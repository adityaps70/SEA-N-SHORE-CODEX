'use server'

import { actionScope } from '@/lib/server/action-scope'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser, type AwsVerifiedUser } from '@/features/auth/aws-queries'
import { messageForErrorCode } from '@/lib/errors/user-messages'
import { assessPlatformText, automatedModerationDetails, moderationBlockMessage, type AutomatedModerationAssessment } from '@/features/moderation/automated'
import { moderationRepository } from '@/features/moderation/repository'
import {
  createPendingPostMediaUpload,
  removeFeedImage,
  verifyPendingPostMedia,
} from './media'
import {
  POST_DOCUMENT_MAX_PAGES,
  POST_IMAGE_MAX_COUNT,
  POST_VIDEO_POSTER_MAX_BYTES,
  POST_VIDEO_POSTER_MIME,
  isOwnedPostMediaStoragePath,
  parsePostVideoStoragePath,
  postVideoPosterStoragePath,
  validatePostMediaMetadata,
} from './media-policy'
import { canUsePlatformAdminAuthority } from '@/features/admin/mfa-gate'
import { feedRepository } from './repository'
import { createMediaUploadUrl } from '@/lib/aws/storage'
import { getAllPostComments, getFeedPage, getMyActivityPosts, getMyCommentActivity, getPostById, getRecentFeedPage, getTopFeedPage } from './queries'
import { feedPreferences } from './preferences'
import { feedCandidateRepository } from '@/features/ranking/feed-candidates'
import {
  commentInputSchema,
  createPostInputSchema,
  deleteCommentInputSchema,
  feedCursorSchema,
  feedRequestSchema,
  pollVoteSchema,
  reactionDetailsSchema,
  reactionSchema,
  repostInputSchema,
  REPOST_COMMENTARY_MAX,
  updateCommentInputSchema,
  updatePostInputSchema,
} from './schemas'
import {
  addPostCommentWithAurora,
  assertPendingMediaDiscardableWithAurora,
  createPollPostWithAurora,
  createStandardPostWithAurora,
  deleteCommentWithAurora,
  deletePostWithAurora,
  restoreDeletedPostWithAurora,
  loadReactionDetailsWithAurora,
  repostPostWithAurora,
  setCommentReactionWithAurora,
  setPollVoteWithAurora,
  setPostLikedWithAurora,
  setPostHiddenWithAurora,
  setPostReactionWithAurora,
  setPostSavedWithAurora,
  unhidePostWithAurora,
  updateCommentWithAurora,
  updatePostWithAurora,
} from './service'
import { POST_CATEGORIES, type FeedComment, type FeedCursor, type FeedPost, type FeedRequest, type PostAudience, type PostCategory, type PostReactionType } from './types'
import { plainFieldErrors } from '@/lib/validation/plain-messages'

export type FeedActionResult = { ok: true } | { ok: false; error: string }
export type RepostActionResult = { ok: true; postId: string } | { ok: false; error: string }
export type UpdatePostActionResult =
  | { ok: true; post: Pick<FeedPost, 'id' | 'body' | 'mentions' | 'audience'> }
  | { ok: false; error: string }

const ORGANIZATION_POST_FORBIDDEN_MESSAGE = 'You can no longer post for this organization. Choose "Yourself" under "Post as", or ask an organization admin for a content role.'

export type PostMediaUploadActionResult =
  | { ok: true; upload: Awaited<ReturnType<typeof createPendingPostMediaUpload>> }
  | { ok: false; error: string }

export type PostMediaUploadsActionResult =
  | { ok: true; uploads: Awaited<ReturnType<typeof createPendingPostMediaUpload>>[] }
  | { ok: false; error: string }

export type PostComposerState = {
  ok?: boolean
  error?: string
  fieldErrors?: Record<string, string[]>
  values?: {
    category?: PostCategory
    body?: string
    mode?: 'standard' | 'poll'
    pollOptions?: string[]
  }
}

export type CommentActionState = {
  ok?: boolean
  error?: string
  fieldErrors?: Record<string, string[]>
  value?: string
  comment?: FeedComment
}

export type DeleteCommentActionResult =
  | { ok: true; commentId: string; comment: FeedComment | null }
  | { ok: false; error: string }

function safeErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  return /^[a-z][a-z0-9_]{0,79}$/.test(message) ? message : 'unknown_error'
}

/** Round 14 (2.8): per-member quotas for posts, comments and reactions. */
const SOCIAL_QUOTA_ERROR_CODES = new Set(['feed_post_rate_limited', 'feed_comment_rate_limited', 'feed_reaction_rate_limited'])

/** The friendly message for a quota error, or null for any other error. */
function socialQuotaMessage(error: unknown): string | null {
  const code = safeErrorCode(error)
  return SOCIAL_QUOTA_ERROR_CODES.has(code) ? messageForErrorCode(code) : null
}

function postMediaReferencesFromFormData(formData: FormData) {
  const manifest = formData.get('mediaManifest')
  if (typeof manifest === 'string' && manifest.trim()) {
    try {
      const parsed = JSON.parse(manifest)
      return Array.isArray(parsed) ? parsed : parsed ? [parsed] : undefined
    } catch {
      return [{ invalidManifest: true }]
    }
  }

  const postId = formData.get('mediaPostId')
  const storagePath = formData.get('mediaStoragePath')
  const mimeType = formData.get('mediaMimeType')
  const size = formData.get('mediaSize')
  const altText = formData.get('altText')
  const hasReference = [postId, storagePath, mimeType, size].some((value) => (
    typeof value === 'string' && value.trim().length > 0
  ))
  if (!hasReference) return undefined
  const fileName = typeof storagePath === 'string' ? storagePath.split('/').at(-1) ?? 'media' : 'media'
  return [{ postId, storagePath, mimeType, size, altText, position: 0, fileName, pageCount: null }]
}

function mentionIds(formData: FormData) {
  return formData.getAll('mentionProfileId')
}

function organizationMentionIds(formData: FormData) {
  return formData.getAll('organizationMentionId')
}

function postInputFromFormData(formData: FormData) {
  const mode: 'standard' | 'poll' = formData.get('mode') === 'poll' ? 'poll' : 'standard'
  return {
    category: formData.get('category') ?? 'technical_discussion',
    body: formData.get('body'),
    mode,
    pollOptions: formData.getAll('pollOption'),
    media: postMediaReferencesFromFormData(formData),
    mentionProfileIds: mentionIds(formData),
    organizationMentionIds: organizationMentionIds(formData),
    companyId: formData.get('companyId'),
    groupId: formData.get('groupId'),
    audience: formData.get('audience'),
  }
}

function safePostValues(formData: FormData): PostComposerState['values'] {
  const raw = postInputFromFormData(formData)
  const category = typeof raw.category === 'string' ? raw.category : undefined
  return {
    category: POST_CATEGORIES.includes(category as PostCategory) ? category as PostCategory : undefined,
    body: typeof raw.body === 'string' && raw.body.length <= 5000 ? raw.body : undefined,
    mode: raw.mode,
    pollOptions: raw.pollOptions.flatMap((value) => typeof value === 'string' && value.length <= 120 ? [value] : []),
  }
}

async function flagAutomatedModeration(
  targetType: 'post' | 'comment',
  targetId: string,
  assessment: AutomatedModerationAssessment,
) {
  if (assessment.decision !== 'review' || !assessment.reason) return
  const details = automatedModerationDetails(assessment)
  if (!details) return
  try {
    await moderationRepository.flagContentAutomatically({
      targetType,
      targetId,
      reason: assessment.reason,
      details,
    })
  } catch (error) {
    console.error('[automated_moderation_flag_failed]', {
      targetType,
      targetId,
      errorCode: safeErrorCode(error),
    })
  }
}

/** Round P3: what a member sees when their session cannot be confirmed (ended, or Cognito unreachable). */
const SESSION_CHECK_FAILED = 'We could not confirm you are signed in. Refresh the page and try again.'

/**
 * Round P3: the signed-in member for a mutation, or null. An ended session or a Cognito timeout used
 * to throw out of the action as a server error (500); it is now an ordinary failed result.
 */
async function actionUser(): Promise<AwsVerifiedUser | null> {
  try {
    return await requireAwsUser()
  } catch {
    return null
  }
}

function revalidateSocialFeed() {
  revalidatePath('/home')
  revalidatePath('/organizations/[slug]', 'page')
  revalidatePath('/activities')
  revalidatePath('/profile')
  revalidatePath('/people/[slug]', 'page')
  revalidatePath('/posts/[id]', 'page')
}

async function hydrateComment(postId: string, commentId: string) {
  const post = await getPostById(postId)
  return post?.comments.find((comment) => comment.id === commentId) ?? null
}

const postMediaUploadBatchSchema = z.object({
  postId: z.string().uuid().optional(),
  files: z.array(z.object({
    mimeType: z.string().min(1).max(100),
    size: z.number().int().positive(),
    fileName: z.string().trim().min(1).max(255),
    pageCount: z.number().int().min(1).max(POST_DOCUMENT_MAX_PAGES).nullable().optional(),
  })).min(1).max(POST_IMAGE_MAX_COUNT),
})

export async function createPostMediaUploads(input: {
  postId?: string
  files: Array<{ mimeType: string; size: number; fileName: string; pageCount?: number | null }>
}): Promise<PostMediaUploadsActionResult> {
  const parsed = postMediaUploadBatchSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: `Choose up to ${POST_IMAGE_MAX_COUNT} supported media files.` }

  const validated = parsed.data.files.map((file) => ({
    file,
    metadata: validatePostMediaMetadata({ mimeType: file.mimeType, size: file.size }),
  }))
  const invalid = validated.find((entry) => !entry.metadata.ok)
  if (invalid && !invalid.metadata.ok) return { ok: false, error: invalid.metadata.error }

  if (parsed.data.files.length > 1 && parsed.data.files.some((file) => !file.mimeType.startsWith('image/'))) {
    return { ok: false, error: `Choose up to ${POST_IMAGE_MAX_COUNT} photos, or attach one video or one PDF document.` }
  }

  const pdf = parsed.data.files.find((file) => file.mimeType === 'application/pdf')
  if (pdf && (pdf.pageCount == null || pdf.pageCount < 1 || pdf.pageCount > POST_DOCUMENT_MAX_PAGES)) {
    return { ok: false, error: `PDF documents can have no more than ${POST_DOCUMENT_MAX_PAGES} pages.` }
  }

  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  const postId = parsed.data.postId ?? crypto.randomUUID()
  try {
    const uploads = await Promise.all(validated.map(({ file, metadata }) => {
      if (!metadata.ok) throw new Error('feed_media_policy_invalid')
      return createPendingPostMediaUpload({
        profileId: user.id,
        postId,
        mimeType: metadata.mimeType,
        size: file.size,
      })
    }))
    return { ok: true, uploads }
  } catch (error) {
    console.error('[feed_media_presign_failed]', { errorCode: safeErrorCode(error) })
    return { ok: false, error: 'We could not prepare your media upload. Please try again.' }
  }
}

export async function createPostMediaUpload(input: {
  mimeType: string
  size: number
  fileName?: string
  pageCount?: number | null
}): Promise<PostMediaUploadActionResult> {
  const result = await createPostMediaUploads({
    files: [{
      mimeType: input.mimeType,
      size: input.size,
      fileName: input.fileName?.trim() || 'media',
      pageCount: input.pageCount ?? null,
    }],
  })
  if (!result.ok) return result
  const upload = result.uploads[0]
  return upload ? { ok: true, upload } : { ok: false, error: 'We could not prepare your media upload. Please try again.' }
}

const discardPendingPostMediaSchema = z.object({
  postId: z.string().uuid(),
  storagePath: z.string().min(1).max(500),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'application/pdf']),
})

export async function discardPendingPostMedia(input: { postId: string; storagePath: string; mimeType: string }): Promise<FeedActionResult> {
  const parsed = discardPendingPostMediaSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'Invalid media.' }
  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  if (!isOwnedPostMediaStoragePath({ profileId: user.id, postId: parsed.data.postId, storagePath: parsed.data.storagePath, mimeType: parsed.data.mimeType })) {
    return { ok: false, error: 'Invalid media.' }
  }
  try {
    await assertPendingMediaDiscardableWithAurora(user.id, parsed.data.storagePath)
    await removeFeedImage(parsed.data.storagePath)
    return { ok: true }
  } catch {
    return { ok: false, error: 'We could not remove this media.' }
  }
}

const postVideoPosterUploadSchema = z.object({
  videoStoragePath: z.string().min(1).max(500),
  size: z.number().int().positive().max(POST_VIDEO_POSTER_MAX_BYTES),
})

export type PostVideoPosterUploadResult = { ok: true; uploadUrl: string; posterPath: string } | { ok: false; error: string }

/**
 * Round H (H1): a signed PUT for a video's poster frame (a JPEG the browser captured), stored next
 * to the video. The video's author may add one while composing or later; a platform administrator
 * may add one to a posted video that has none (the backfill). Nothing is written to the database.
 */
export async function createPostVideoPosterUpload(input: { videoStoragePath: string; size: number }): Promise<PostVideoPosterUploadResult> {
  const parsed = postVideoPosterUploadSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'Invalid poster.' }
  const video = parsePostVideoStoragePath(parsed.data.videoStoragePath)
  const posterPath = postVideoPosterStoragePath(parsed.data.videoStoragePath)
  if (!video || !posterPath) return { ok: false, error: 'Invalid poster.' }

  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  try {
    const allowed = video.profileId === user.id
      || (await canUsePlatformAdminAuthority(user.id) && await feedRepository.isPostMediaAttached(parsed.data.videoStoragePath))
    if (!allowed) return { ok: false, error: 'Invalid poster.' }
    const uploadUrl = await createMediaUploadUrl({ key: posterPath, contentType: POST_VIDEO_POSTER_MIME, contentLength: parsed.data.size })
    return { ok: true, uploadUrl, posterPath }
  } catch (error) {
    console.error('[feed_video_poster_presign_failed]', { errorCode: safeErrorCode(error) })
    return { ok: false, error: 'We could not prepare the poster upload.' }
  }
}

export async function createPost(_previousState: PostComposerState, formData: FormData): Promise<PostComposerState> {
  const parsed = createPostInputSchema.safeParse(postInputFromFormData(formData))
  if (!parsed.success) {
    return { fieldErrors: plainFieldErrors(parsed.error), values: safePostValues(formData) }
  }
  const data = parsed.data
  const moderation = assessPlatformText([
    data.body,
    ...(data.mode === 'poll' ? data.pollOptions : []),
    ...(data.media?.map((media) => media.altText) ?? []),
  ])
  if (moderation.decision === 'block') {
    return { error: moderationBlockMessage(), values: safePostValues(formData) }
  }

  const user = await actionUser()
  if (!user) return { error: SESSION_CHECK_FAILED, values: safePostValues(formData) }

  if (data.mode === 'poll') {
    try {
      const postId = await createPollPostWithAurora(user.id, {
        category: data.category,
        body: data.body,
        pollOptions: data.pollOptions,
        mentionProfileIds: data.mentionProfileIds,
        organizationMentionIds: data.organizationMentionIds,
        ...(data.companyId ? { companyId: data.companyId } : {}),
        ...(data.groupId ? { groupId: data.groupId } : {}),
        audience: data.audience,
      })
      await flagAutomatedModeration('post', postId, moderation)
      console.info('[feed_publish_success]', { postId, hasMedia: false })
    } catch (error) {
      console.error('[feed_publish_failed]', { stage: 'aurora_create', hasMedia: false, errorCode: safeErrorCode(error) })
      if (safeErrorCode(error) === 'feed_organization_post_forbidden') return { error: ORGANIZATION_POST_FORBIDDEN_MESSAGE, values: safePostValues(formData) }
      const quotaMessage = socialQuotaMessage(error)
      if (quotaMessage) return { error: quotaMessage, values: safePostValues(formData) }
      return { error: 'We could not publish your poll. Your entries are still here.', values: safePostValues(formData) }
    }
  } else if (data.media?.length) {
    const postId = data.media[0]?.postId
    if (!postId) return { error: 'We could not verify your uploaded media. Please upload it again.', values: safePostValues(formData) }
    try {
      for (const media of data.media) {
        await verifyPendingPostMedia({
          profileId: user.id,
          postId,
          storagePath: media.storagePath,
          mimeType: media.mimeType,
          size: media.size,
          pageCount: media.pageCount,
        })
      }
    } catch (error) {
      console.error('[feed_publish_failed]', { stage: 'media_verify', postId, hasMedia: true, errorCode: safeErrorCode(error) })
      return { error: 'We could not verify your uploaded media. Please upload it again.', values: safePostValues(formData) }
    }
    try {
      await createStandardPostWithAurora(user.id, {
        id: postId,
        category: data.category,
        body: data.body,
        media: data.media.map((media) => ({
          storagePath: media.storagePath,
          mimeType: media.mimeType,
          altText: media.altText || null,
          position: media.position,
          fileName: media.fileName,
          pageCount: media.pageCount,
        })),
        mentionProfileIds: data.mentionProfileIds,
        organizationMentionIds: data.organizationMentionIds,
        photoTags: data.media.flatMap((media) => media.taggedProfileIds.length && media.mimeType.startsWith('image/')
          ? [{ storagePath: media.storagePath, profileIds: media.taggedProfileIds }]
          : []),
        ...(data.companyId ? { companyId: data.companyId } : {}),
        ...(data.groupId ? { groupId: data.groupId } : {}),
        audience: data.audience,
      })
      await flagAutomatedModeration('post', postId, moderation)
      console.info('[feed_publish_success]', { postId, hasMedia: true, mediaCount: data.media.length })
    } catch (error) {
      console.error('[feed_publish_failed]', { stage: 'aurora_create', postId, hasMedia: true, errorCode: safeErrorCode(error) })
      if (safeErrorCode(error) === 'feed_organization_post_forbidden') {
        // Keep the uploaded media: the member can switch to posting as themselves and publish it.
        return { error: ORGANIZATION_POST_FORBIDDEN_MESSAGE, values: safePostValues(formData) }
      }
      // Keep the uploaded media here too, so the member can publish it once they may post again.
      const quotaMessage = socialQuotaMessage(error)
      if (quotaMessage) return { error: quotaMessage, values: safePostValues(formData) }
      await Promise.allSettled(data.media.map((media) => removeFeedImage(media.storagePath)))
      return { error: 'We could not attach your media, so the post was not published.', values: safePostValues(formData) }
    }
  } else {
    try {
      const postId = await createStandardPostWithAurora(user.id, {
        category: data.category,
        body: data.body,
        mentionProfileIds: data.mentionProfileIds,
        organizationMentionIds: data.organizationMentionIds,
        ...(data.companyId ? { companyId: data.companyId } : {}),
        ...(data.groupId ? { groupId: data.groupId } : {}),
        audience: data.audience,
      })
      await flagAutomatedModeration('post', postId, moderation)
      console.info('[feed_publish_success]', { postId, hasMedia: false })
    } catch (error) {
      console.error('[feed_publish_failed]', { stage: 'aurora_create', hasMedia: false, errorCode: safeErrorCode(error) })
      if (safeErrorCode(error) === 'feed_organization_post_forbidden') return { error: ORGANIZATION_POST_FORBIDDEN_MESSAGE, values: safePostValues(formData) }
      const quotaMessage = socialQuotaMessage(error)
      if (quotaMessage) return { error: quotaMessage, values: safePostValues(formData) }
      return { error: 'We could not publish your post. Your entries are still here.', values: safePostValues(formData) }
    }
  }
  revalidateSocialFeed()
  return { ok: true }
}

export async function loadFeedPage(input: FeedRequest) {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const parsed = feedRequestSchema.safeParse(input)
    if (!parsed.success) return { ok: false as const, error: 'The next feed page request was invalid.' }
    try { return { ok: true as const, page: await getFeedPage(parsed.data) } }
    catch { return { ok: false as const, error: 'We could not load more posts.' } }
  })
}

const topPageSchema = z.object({
  sessionId: z.string().uuid().optional(),
  position: z.number().int().min(0).max(10_000).optional(),
  debug: z.boolean().optional(),
})

/**
 * Round G: a page of "Top for you". Without a session it starts a new visit (a refresh or the
 * "N new posts" button): a new snapshot that leaves out everything already seen.
 */
export async function loadTopFeedPage(input: { sessionId?: string; position?: number; debug?: boolean }) {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const parsed = topPageSchema.safeParse(input ?? {})
    if (!parsed.success) return { ok: false as const, error: 'The next feed page request was invalid.' }
    try { return { ok: true as const, page: await getTopFeedPage(parsed.data) } }
    catch { return { ok: false as const, error: 'We could not load more posts.' } }
  })
}

/** Round G: a page of Recent (newest first, mutes applied, reposts collapsed). */
export async function loadRecentFeedPage(input: FeedRequest) {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const parsed = feedRequestSchema.safeParse(input)
    if (!parsed.success) return { ok: false as const, error: 'The next feed page request was invalid.' }
    try { return { ok: true as const, page: await getRecentFeedPage(parsed.data) } }
    catch { return { ok: false as const, error: 'We could not load more posts.' } }
  })
}

/** Round G: Top for you or Recent, remembered on the server for every device. */
export async function setFeedMode(mode: string) {
  if (mode !== 'top' && mode !== 'recent') return { ok: false as const, error: 'Unknown feed mode.' }
  try {
    const user = await requireAwsUser()
    await feedPreferences.setMode(user.id, mode)
    return { ok: true as const }
  } catch {
    return { ok: false as const, error: 'We could not change the feed. Please try again.' }
  }
}

/**
 * Round G: "N new posts" for Top for you: a cheap count of unseen posts from the member's network
 * since the snapshot was built. It never builds or returns a page.
 */
export async function countNewTopPosts(input: { since: string | Date }) {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    // ISO text from the page; a Date (how a post's createdAt crosses from the server) is accepted as well.
    const since = z.union([z.string().datetime({ offset: true }), z.date()]).safeParse(input?.since)
    if (!since.success) return { ok: false as const, count: 0 }
    try {
      const user = await requireAwsUser()
      return { ok: true as const, count: await feedCandidateRepository.countNewPosts(user.id, new Date(since.data)) }
    } catch {
      return { ok: false as const, count: 0 }
    }
  })
}

/** Round G: every comment of a post, for "View all comments" under a feed card's preview. */
export async function loadAllPostComments(postId: string) {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    if (!z.string().uuid().safeParse(postId).success) return { ok: false as const, error: 'Invalid post.' }
    try {
      const comments = await getAllPostComments(postId)
      return comments ? { ok: true as const, comments } : { ok: false as const, error: 'This post is no longer available.' }
    } catch {
      return { ok: false as const, error: 'We could not load the comments.' }
    }
  })
}

/** Round 14 (3.7): the next 20 of the member's own posts on My Activities › Posts. */
export async function loadMyActivityPostsPage(input: { cursor: FeedCursor }) {
  const cursor = feedCursorSchema.safeParse(input?.cursor)
  if (!cursor.success) return { ok: false as const, error: 'The next page request was invalid.' }
  try { return { ok: true as const, page: await getMyActivityPosts(cursor.data) } }
  catch { return { ok: false as const, error: 'We could not load more posts.' } }
}

/** Round 14 (3.7): the next 20 posts the member commented on, for My Activities › Comments. */
export async function loadMyCommentActivityPage(input: { cursor: FeedCursor }) {
  const cursor = feedCursorSchema.safeParse(input?.cursor)
  if (!cursor.success) return { ok: false as const, error: 'The next page request was invalid.' }
  try { return { ok: true as const, page: await getMyCommentActivity(cursor.data) } }
  catch { return { ok: false as const, error: 'We could not load more comments.' } }
}

export async function loadReactionDetails(input: unknown) {
  const parsed = reactionDetailsSchema.safeParse(input)
  if (!parsed.success) return { ok: false as const, error: 'Invalid reaction request.' }
  try {
    const user = await requireAwsUser()
    const page = await loadReactionDetailsWithAurora(user.id, parsed.data)
    return { ok: true as const, page }
  } catch {
    return { ok: false as const, error: 'We could not load reactions.' }
  }
}

const postIdSchema = z.string().uuid()
const REPOST_COMMENTARY_LIMIT_LABEL = REPOST_COMMENTARY_MAX.toLocaleString('en')
const commentIdSchema = z.string().uuid()

export async function deletePost(postId: string): Promise<FeedActionResult> {
  const parsedId = postIdSchema.safeParse(postId)
  if (!parsedId.success) return { ok: false, error: 'Invalid post.' }
  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  try { await deletePostWithAurora(user.id, parsedId.data) }
  catch { return { ok: false, error: 'We could not delete this post.' } }
  revalidatePath('/saved')
  revalidateSocialFeed()
  return { ok: true }
}

/**
 * Edits a post's text. Authors can edit their own posts; for organization posts the author
 * must still post for that organization, and its owners and administrators can edit too.
 */
export async function updatePost(input: { postId: string; body: string; mentionProfileIds?: string[]; organizationMentionIds?: string[]; audience?: PostAudience }): Promise<UpdatePostActionResult> {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const parsed = updatePostInputSchema.safeParse(input)
    if (!parsed.success) {
      const fieldErrors = plainFieldErrors(parsed.error)
      return { ok: false, error: fieldErrors.body?.[0] ?? fieldErrors.mentionProfileIds?.[0] ?? 'This post could not be found. Refresh the page and try again.' }
    }
    const moderation = parsed.data.body ? assessPlatformText([parsed.data.body]) : null
    if (moderation?.decision === 'block') return { ok: false, error: moderationBlockMessage() }
    const user = await actionUser()
    if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
    try {
      await updatePostWithAurora(user.id, parsed.data.postId, {
        body: parsed.data.body,
        mentionProfileIds: parsed.data.mentionProfileIds,
        organizationMentionIds: parsed.data.organizationMentionIds,
        ...(parsed.data.audience ? { audience: parsed.data.audience } : {}),
      })
    } catch (error) {
      const code = safeErrorCode(error)
      if (code === 'feed_post_edit_forbidden') return { ok: false, error: 'You can no longer edit this post. Only its author and the organization admins can change it.' }
      if (code === 'feed_post_body_required') return { ok: false, error: 'Write something before saving.' }
      if (code === 'feed_post_body_too_long') return { ok: false, error: `Keep your thoughts to ${REPOST_COMMENTARY_LIMIT_LABEL} characters or fewer.` }
      if (code === 'feed_interaction_unavailable') return { ok: false, error: 'This post is no longer available. Refresh the page to see the latest feed.' }
      return { ok: false, error: 'We could not save your changes. Your edits are still here; please try again.' }
    }
    if (moderation) await flagAutomatedModeration('post', parsed.data.postId, moderation)
    revalidatePath('/saved')
    revalidateSocialFeed()
    const refreshed = await getPostById(parsed.data.postId).catch(() => null)
    return {
      ok: true,
      post: refreshed
        ? { id: refreshed.id, body: refreshed.body, mentions: refreshed.mentions ?? [], ...(refreshed.audience ? { audience: refreshed.audience } : {}) }
        : { id: parsed.data.postId, body: parsed.data.body, mentions: [] },
    }
  })
}

export async function restoreDeletedPost(postId: string): Promise<FeedActionResult> {
  const parsedId = postIdSchema.safeParse(postId)
  if (!parsedId.success) return { ok: false, error: 'Invalid post.' }
  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  try {
    await restoreDeletedPostWithAurora(user.id, parsedId.data)
  } catch (error) {
    const code = safeErrorCode(error)
    if (code === 'feed_post_restore_organization_forbidden') {
      return { ok: false, error: 'This post was published as an organization you no longer post for, so it cannot be restored. Ask an organization admin for a content role first.' }
    }
    return {
      ok: false,
      error: code === 'feed_post_restore_unavailable'
        ? 'This post can no longer be restored.'
        : 'We could not restore this post.',
    }
  }
  revalidateSocialFeed()
  return { ok: true }
}

export async function repostPost(
  postId: string,
  input: { body?: string; mentionProfileIds?: string[]; organizationMentionIds?: string[] } = {},
): Promise<RepostActionResult> {
  const parsed = repostInputSchema.safeParse({ postId, body: input.body, mentionProfileIds: input.mentionProfileIds, organizationMentionIds: input.organizationMentionIds })
  if (!parsed.success) {
    const bodyError = plainFieldErrors(parsed.error).body?.[0]
    return { ok: false, error: bodyError ?? 'Invalid post.' }
  }
  const commentary = parsed.data.body
  const moderation = commentary ? assessPlatformText([commentary]) : null
  if (moderation?.decision === 'block') return { ok: false, error: moderationBlockMessage() }
  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  try {
    const repostId = commentary
      ? await repostPostWithAurora(user.id, parsed.data.postId, {
        body: commentary,
        mentionProfileIds: parsed.data.mentionProfileIds,
        organizationMentionIds: parsed.data.organizationMentionIds,
      })
      : await repostPostWithAurora(user.id, parsed.data.postId)
    if (moderation) await flagAutomatedModeration('post', repostId, moderation)
    revalidateSocialFeed()
    return { ok: true, postId: repostId }
  } catch (error) {
    const code = safeErrorCode(error)
    if (code === 'feed_repost_duplicate') return { ok: false, error: 'You already reposted this post.' }
    if (code === 'feed_repost_source_unavailable' || code === 'feed_interaction_unavailable') {
      return { ok: false, error: 'This post is no longer available to repost.' }
    }
    return { ok: false, error: socialQuotaMessage(error) ?? 'We could not repost this post.' }
  }
}

export async function setPostReaction(postId: string, reaction: PostReactionType | null): Promise<FeedActionResult> {
  const parsedId = postIdSchema.safeParse(postId)
  const parsedReaction = reaction === null ? { success: true as const, data: null } : reactionSchema.safeParse(reaction)
  if (!parsedId.success || !parsedReaction.success) return { ok: false, error: 'Invalid reaction.' }
  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  try { await setPostReactionWithAurora(user.id, parsedId.data, parsedReaction.data) }
  catch (error) { return { ok: false, error: socialQuotaMessage(error) ?? 'We could not update your reaction.' } }
  return { ok: true }
}

export async function setPostLiked(postId: string, liked: boolean): Promise<FeedActionResult> {
  const parsedId = postIdSchema.safeParse(postId)
  if (!parsedId.success || typeof liked !== 'boolean') return { ok: false, error: 'Invalid post.' }
  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  try { await setPostLikedWithAurora(user.id, parsedId.data, liked) }
  catch (error) { return { ok: false, error: socialQuotaMessage(error) ?? 'We could not update your like.' } }
  // Round P3: no revalidatePath on likes, saves or poll votes. Any revalidation re-renders the whole
  // current page into the action response; the card already shows the new state.
  return { ok: true }
}

export async function setCommentReaction(commentId: string, reaction: PostReactionType | null): Promise<FeedActionResult> {
  const parsedId = commentIdSchema.safeParse(commentId)
  const parsedReaction = reaction === null ? { success: true as const, data: null } : reactionSchema.safeParse(reaction)
  if (!parsedId.success || !parsedReaction.success) return { ok: false, error: 'Invalid reaction.' }
  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  try { await setCommentReactionWithAurora(user.id, parsedId.data, parsedReaction.data) }
  catch (error) { return { ok: false, error: socialQuotaMessage(error) ?? 'We could not update your comment reaction.' } }
  return { ok: true }
}

export async function setPostSaved(postId: string, saved: boolean): Promise<FeedActionResult> {
  const parsedId = postIdSchema.safeParse(postId)
  if (!parsedId.success || typeof saved !== 'boolean') return { ok: false, error: 'Invalid post.' }
  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  try { await setPostSavedWithAurora(user.id, parsedId.data, saved) }
  catch { return { ok: false, error: 'We could not update your saved posts.' } }
  return { ok: true }
}

/**
 * Hides a post from the signed-in member's own feed. Deliberately does not revalidate the
 * feed route: the card stays mounted so the member can undo straight away.
 */
export async function setPostHidden(postId: string, hidden: boolean): Promise<FeedActionResult> {
  const parsedId = postIdSchema.safeParse(postId)
  if (!parsedId.success || typeof hidden !== 'boolean') return { ok: false, error: 'Invalid post.' }
  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  try {
    await setPostHiddenWithAurora(user.id, parsedId.data, hidden)
  } catch (error) {
    if (safeErrorCode(error) === 'feed_hide_own_post') return { ok: false, error: 'You cannot hide your own post. Delete it instead if you no longer want it shown.' }
    return {
      ok: false,
      error: hidden
        ? 'We could not hide this post. Please try again.'
        : 'We could not show this post again. Please try again.',
    }
  }
  return { ok: true }
}

/**
 * Shows a post the member hid (from My Activities › Hidden posts) in their feed and on
 * organization pages again.
 */
export async function unhidePost(postId: string): Promise<FeedActionResult> {
  const parsedId = postIdSchema.safeParse(postId)
  if (!parsedId.success) return { ok: false, error: 'Invalid post.' }
  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  try {
    await unhidePostWithAurora(user.id, parsedId.data)
  } catch {
    return { ok: false, error: 'We could not show this post again. Please try again.' }
  }
  revalidatePath('/activities')
  revalidatePath('/home')
  revalidatePath('/organizations/[slug]', 'page')
  return { ok: true }
}

export async function addComment(_previousState: CommentActionState, formData: FormData): Promise<CommentActionState> {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const raw = {
      postId: formData.get('postId'),
      body: formData.get('body'),
      parentCommentId: formData.get('parentCommentId'),
      mentionProfileIds: mentionIds(formData),
      organizationMentionIds: organizationMentionIds(formData),
    }
    const parsed = commentInputSchema.safeParse(raw)
    if (!parsed.success) {
      return {
        fieldErrors: plainFieldErrors(parsed.error),
        value: typeof raw.body === 'string' && raw.body.length <= 2000 ? raw.body : undefined,
      }
    }
    const moderation = assessPlatformText([parsed.data.body])
    if (moderation.decision === 'block') {
      return { error: moderationBlockMessage(), value: parsed.data.body }
    }
    const user = await actionUser()
    if (!user) return { error: SESSION_CHECK_FAILED, value: parsed.data.body }
    try {
      const commentId = await addPostCommentWithAurora(
        user.id,
        parsed.data.postId,
        parsed.data.body,
        parsed.data.parentCommentId ?? null,
        parsed.data.mentionProfileIds,
        parsed.data.organizationMentionIds,
      )
      await flagAutomatedModeration('comment', commentId, moderation)
      const comment = await hydrateComment(parsed.data.postId, commentId)
      if (!comment) return { error: 'We could not refresh your comment.', value: parsed.data.body }
      return { ok: true, comment }
    } catch (error) {
      return { error: socialQuotaMessage(error) ?? 'We could not add your comment.', value: parsed.data.body }
    }
  })
}

export async function updateComment(_previousState: CommentActionState, formData: FormData): Promise<CommentActionState> {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const rawBody = formData.get('body')
    const rawValue = typeof rawBody === 'string' && rawBody.length <= 2000 ? rawBody : undefined
    const parsed = updateCommentInputSchema.safeParse({
      commentId: formData.get('commentId'),
      body: rawBody,
      mentionProfileIds: mentionIds(formData),
      organizationMentionIds: organizationMentionIds(formData),
    })
    if (!parsed.success) {
      return {
        fieldErrors: plainFieldErrors(parsed.error),
        value: rawValue,
      }
    }
    const moderation = assessPlatformText([parsed.data.body])
    if (moderation.decision === 'block') {
      return { error: moderationBlockMessage(), value: rawValue }
    }
    const user = await actionUser()
    if (!user) return { error: SESSION_CHECK_FAILED, value: rawValue }
    try {
      const updated = await updateCommentWithAurora(
        user.id,
        parsed.data.commentId,
        parsed.data.body,
        parsed.data.mentionProfileIds,
        parsed.data.organizationMentionIds,
      )
      await flagAutomatedModeration('comment', updated.id, moderation)
      const comment = await hydrateComment(updated.postId, updated.id)
      if (!comment) return { error: 'We could not refresh your comment.', value: rawValue }
      return { ok: true, comment }
    } catch (error) {
      return {
        error: error instanceof Error && error.message === 'feed_comment_edit_expired'
          ? 'Comments can only be edited for 15 minutes after posting.'
          : 'We could not update this comment.',
        value: rawValue,
      }
    }
  })
}

export async function deleteComment(commentId: string): Promise<DeleteCommentActionResult> {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const parsed = deleteCommentInputSchema.safeParse({ commentId })
    if (!parsed.success) return { ok: false, error: 'Invalid comment.' }
    const user = await actionUser()
    if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
    try {
      const deleted = await deleteCommentWithAurora(user.id, parsed.data.commentId)
      const comment = await hydrateComment(deleted.postId, deleted.id)
      return { ok: true, commentId: deleted.id, comment }
    } catch {
      return { ok: false, error: 'We could not delete this comment.' }
    }
  })
}

export async function setPollVote(postId: string, optionId: string): Promise<FeedActionResult> {
  const parsed = pollVoteSchema.safeParse({ postId, optionId })
  if (!parsed.success) return { ok: false, error: 'Invalid poll option.' }
  const user = await actionUser()
  if (!user) return { ok: false, error: SESSION_CHECK_FAILED }
  try { await setPollVoteWithAurora(user.id, parsed.data.postId, parsed.data.optionId) }
  catch { return { ok: false, error: 'We could not record your vote.' } }
  return { ok: true }
}
