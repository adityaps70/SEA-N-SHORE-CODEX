import { z } from 'zod'
import { POST_DOCUMENT_MAX_PAGES, POST_IMAGE_MAX_COUNT } from './media-policy'
import { POST_AUDIENCES, POST_CATEGORIES, POST_REACTIONS } from './types'
import { feedVideoConversionEnabled } from './video-conversion-switch'

const normalizePollOptions = (value: unknown) => {
  const source = Array.isArray(value) ? value : []
  const seen = new Set<string>()
  return source.flatMap((entry) => {
    if (typeof entry !== 'string') return []
    const option = entry.trim()
    if (!option) return []
    const key = option.toLocaleLowerCase('en')
    if (seen.has(key)) return []
    seen.add(key)
    return [option]
  })
}

const normalizeMentionIds = (value: unknown) => {
  const source = Array.isArray(value) ? value : value == null ? [] : [value]
  return [...new Set(source.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0))]
}

const bodySchema = z.string().trim().min(1, 'Write something before posting.').max(5000, 'Keep posts to 5,000 characters or fewer.')
const commentBodySchema = z.string().trim().min(1, 'Write a comment first.').max(2000, 'Keep comments to 2,000 characters or fewer.')
const mentionIdsSchema = z.preprocess(normalizeMentionIds, z.array(z.string().uuid()).max(20, 'Mention no more than 20 members.')).default([])
/** Organizations tagged with @ (round 9B); the same shape as member mentions. */
const organizationMentionIdsSchema = z.preprocess(normalizeMentionIds, z.array(z.string().uuid()).max(20, 'Tag no more than 20 organizations.')).default([])
/** Empty form values mean "not in a group". */
const groupIdSchema = z.preprocess(
  (value) => value === '' || value == null ? undefined : value,
  z.string().uuid('Choose the group again.').optional(),
)
/** Members tagged in one photo; the composer sends them inside the media manifest. */
const photoTagIdsSchema = z.preprocess(normalizeMentionIds, z.array(z.string().uuid()).max(20, 'Tag no more than 20 people in a photo.')).default([])
/** Empty form values mean "post as yourself". */
/** Who can see the post (round F). A missing value keeps the post members-only. */
export const postAudienceSchema = z.preprocess(
  (value) => value === '' || value == null ? 'members' : value,
  z.enum(POST_AUDIENCES, { error: 'Choose who can see this post.' }),
)
const postAsCompanySchema = z.preprocess(
  (value) => value === '' || value == null ? undefined : value,
  z.string().uuid('Choose who this post is from again.').optional(),
)
const pollOptionsSchema = z.preprocess(
  normalizePollOptions,
  z.array(z.string().max(120, 'Keep each poll option to 120 characters or fewer.')).min(2, 'Add at least two distinct poll options.').max(6, 'Add no more than six poll options.'),
)

export const reactionSchema = z.enum(POST_REACTIONS)

export const reactionDetailsSchema = z.object({
  targetType: z.enum(['post', 'comment']),
  targetId: z.string().uuid(),
  reaction: reactionSchema.optional(),
  cursor: z.string().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(50).default(30),
})

export const postMediaReferenceSchema = z.object({
  postId: z.string().uuid(),
  storagePath: z.string().min(1).max(500),
  // 'video/quicktime': an iPhone video, accepted only while feed video conversion is switched on (refused, as before,
  // while it is off).
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'application/pdf', 'video/quicktime'])
    .refine((mimeType) => mimeType !== 'video/quicktime' || feedVideoConversionEnabled(), 'Choose a JPEG, PNG, WebP, MP4, WebM, or PDF file.'),
  size: z.coerce.number().int().positive(),
  altText: z.string().trim().max(300).optional().default(''),
  position: z.coerce.number().int().min(0).max(POST_IMAGE_MAX_COUNT - 1),
  fileName: z.string().trim().min(1).max(255),
  pageCount: z.preprocess(
    (value) => value === '' || value == null ? null : Number(value),
    z.number().int().min(1).max(POST_DOCUMENT_MAX_PAGES, `PDF documents can have no more than ${POST_DOCUMENT_MAX_PAGES} pages.`).nullable(),
  ).default(null),
  taggedProfileIds: photoTagIdsSchema,
}).superRefine((media, context) => {
  if (media.mimeType === 'application/pdf' && media.pageCount === null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['pageCount'],
      message: 'PDF page count is required.',
    })
  }
  if (media.mimeType !== 'application/pdf' && media.pageCount !== null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['pageCount'],
      message: 'Only PDF documents can include a page count.',
    })
  }
})

const postMediaCollectionSchema = z.array(postMediaReferenceSchema)
  .max(POST_IMAGE_MAX_COUNT, `Add no more than ${POST_IMAGE_MAX_COUNT} photos.`)
  .superRefine((media, context) => {
    if (!media.length) return
    const postIds = new Set(media.map((item) => item.postId))
    if (postIds.size !== 1) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'All media in a post must share one upload session.',
      })
    }

    const positions = media.map((item) => item.position)
    if (new Set(positions).size !== positions.length || positions.some((position) => position < 0 || position >= media.length)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Media positions must be unique and contiguous.',
      })
    }

    const imageCount = media.filter((item) => item.mimeType.startsWith('image/')).length
    if (media.length > 1 && imageCount !== media.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Choose up to 20 images, or attach one video or one PDF document.',
      })
    }
  })
  .transform((media) => [...media].sort((a, b) => a.position - b.position))

const standardPostSchema = z.object({
  category: z.enum(POST_CATEGORIES),
  body: bodySchema,
  mode: z.literal('standard'),
  pollOptions: z.preprocess(() => [], z.array(z.never()).max(0)).optional().default([]),
  media: postMediaCollectionSchema.optional(),
  mentionProfileIds: mentionIdsSchema,
  organizationMentionIds: organizationMentionIdsSchema,
  companyId: postAsCompanySchema,
  groupId: groupIdSchema,
  audience: postAudienceSchema,
})

const pollPostSchema = z.object({
  category: z.enum(POST_CATEGORIES),
  body: bodySchema,
  mode: z.literal('poll'),
  pollOptions: pollOptionsSchema,
  media: z.never({ error: 'Technical polls cannot include media.' }).optional(),
  mentionProfileIds: mentionIdsSchema,
  organizationMentionIds: organizationMentionIdsSchema,
  companyId: postAsCompanySchema,
  groupId: groupIdSchema,
  audience: postAudienceSchema,
})

export const createPostInputSchema = z.discriminatedUnion('mode', [standardPostSchema, pollPostSchema])

export const commentInputSchema = z.object({
  postId: z.string().uuid(),
  body: commentBodySchema,
  parentCommentId: z.preprocess((value) => value === '' || value == null ? undefined : value, z.string().uuid().optional()),
  mentionProfileIds: mentionIdsSchema,
  organizationMentionIds: organizationMentionIdsSchema,
})

export const updateCommentInputSchema = z.object({
  commentId: z.string().uuid(),
  body: commentBodySchema,
  mentionProfileIds: mentionIdsSchema,
  organizationMentionIds: organizationMentionIdsSchema,
})

export const deleteCommentInputSchema = z.object({
  commentId: z.string().uuid(),
})

export const REPOST_COMMENTARY_MAX = 3000

/** Editing keeps the post type; the service decides whether an empty body is allowed (reposts only). */
export const updatePostInputSchema = z.object({
  postId: z.string().uuid(),
  body: z.preprocess(
    (value) => typeof value === 'string' ? value : '',
    z.string().trim().max(5000, 'Keep posts to 5,000 characters or fewer.'),
  ),
  mentionProfileIds: mentionIdsSchema,
  organizationMentionIds: organizationMentionIdsSchema,
  /** Left out by older clients: the audience then stays as it is. */
  audience: z.enum(POST_AUDIENCES).optional(),
})

export const repostInputSchema = z.object({
  postId: z.string().uuid(),
  body: z.preprocess(
    (value) => typeof value === 'string' ? value : '',
    z.string().trim().max(REPOST_COMMENTARY_MAX, `Keep your thoughts to ${REPOST_COMMENTARY_MAX.toLocaleString('en')} characters or fewer.`),
  ),
  mentionProfileIds: mentionIdsSchema,
  organizationMentionIds: organizationMentionIdsSchema,
})

export const SHARE_MESSAGE_NOTE_MAX = 1000

export const sendPostInputSchema = z.object({
  postId: z.string().uuid(),
  recipientProfileId: z.string().uuid(),
  note: z.preprocess(
    (value) => typeof value === 'string' ? value : '',
    z.string().trim().max(SHARE_MESSAGE_NOTE_MAX, `Keep your note to ${SHARE_MESSAGE_NOTE_MAX.toLocaleString('en')} characters or fewer.`),
  ),
})

export const shareRecipientSearchSchema = z.object({
  query: z.preprocess((value) => typeof value === 'string' ? value : '', z.string().trim().max(80)),
})

export const feedCursorSchema = z.object({
  createdAt: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
})

export const feedRequestSchema = z.object({
  category: z.enum(POST_CATEGORIES).optional(),
  companyId: z.string().uuid().optional(),
  groupId: z.string().uuid().optional(),
  hashtag: z.string().regex(/^[a-z0-9_]{1,64}$/).optional(),
  cursor: feedCursorSchema.optional(),
  limit: z.number().int().min(1).max(20).default(12),
})

export const pollVoteSchema = z.object({
  postId: z.string().uuid(),
  optionId: z.string().uuid(),
})

export function parseFeedCategory(value: unknown) {
  const parsed = z.enum(POST_CATEGORIES).safeParse(value)
  return parsed.success ? parsed.data : undefined
}

export type PostMediaReferenceInput = z.infer<typeof postMediaReferenceSchema>
export type CreatePostInput = z.infer<typeof createPostInputSchema>
export type CommentInput = z.infer<typeof commentInputSchema>
export type UpdateCommentInput = z.infer<typeof updateCommentInputSchema>
export type UpdatePostInput = z.infer<typeof updatePostInputSchema>
export type DeleteCommentInput = z.infer<typeof deleteCommentInputSchema>
export type FeedRequestInput = z.infer<typeof feedRequestSchema>
export type ReactionDetailsInput = z.infer<typeof reactionDetailsSchema>
