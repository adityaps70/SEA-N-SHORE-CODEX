import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { createFeedQueries } from '@/features/feed/queries'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import { POST_IMAGE_MAX_BYTES, POST_IMAGE_MAX_COUNT, POST_MEDIA_MIME_EXTENSION, postUploadExtension, type PostMediaMime, type PostUploadMime } from '@/features/feed/media-policy'
import {
  POST_MEDIA_INVALID,
  checkDiscardPendingPostMedia,
  checkPostMediaUploadBatch,
  checkPostVideoPosterUpload,
  type CheckedDiscardPendingPostMedia,
  type CheckedPostMediaUploadBatch,
  type CheckedPostVideoPosterUpload,
} from '@/features/feed/media-upload-rules'
import { createPostInputSchema } from '@/features/feed/schemas'
import type { FeedPost, PostAudience, PostCategory } from '@/features/feed/types'
import { toMobilePosts, type MobilePost, type MobileVideoUrls } from './feed'
import { mobileError, mobileJson, readMobileJsonBody } from './http'
import { mentionFields, mentionIssueMessage } from './mention-ids'

/**
 * Mobile app (API v1): writing a post from the app, with the website's own feed code (features/feed): the website's
 * input rules (createPostInputSchema: 1–5,000 characters, a category, 2–6 distinct poll options of up to 120
 * characters, up to 10 photos), its safety filter on the text, poll options and photo descriptions, its media checks
 * (the photo must be the member's own pending upload, really stored, of the declared type and size), its per-member
 * posting quota and its post service. The app posts as the member, or (C1) with `companyId` as an organization the
 * member may post for (GET /posts/publishers; the service checks canPostAsOrganization). Batch 4: with `groupId`
 * the post goes into that community, with the website's rule that only its active members post there; a community post
 * is always for the community's members, whatever `audience` says (features/feed/service.ts audienceFor).
 *
 * POST /posts/uploads { photos: [{ mimeType, size }] }   1–10 JPEG, PNG or WebP photos of up to 5 MB
 *      → 200 { postId, uploads: [{ storagePath, uploadUrl, mimeType, size }] }
 *        The app PUTs each photo to its `uploadUrl` with that Content-Type, then sends the post with the `postId`.
 * POST /posts/uploads { files: [{ mimeType, size, pageCount? }], postId? }   batch 6: the website's composer rules
 *      (features/feed/media-upload-rules.ts): 1–10 photos (JPEG, PNG, WebP, 5 MiB each), or one video (MP4 or WebM,
 *      100 MB; the app keeps it to 3 minutes, as the website's composer does), or one PDF (25 MB, 1–50 pages, the
 *      `pageCount` the app read from the file). `postId` adds to an upload the app already started.
 *      iPhone videos (Dec 2026, only while FEED_VIDEO_CONVERSION_ENABLED is on): one MOV (`video/quicktime`) of up to
 *      200 MB, with the optional `durationSeconds`, `width` and `height` the app read from it (over 3 minutes is
 *      refused). The post then shows the video once it has been converted to MP4. GET /config `feedMedia` says
 *      which videos are accepted.
 *      → 200 { postId, uploads: [...] } as above
 * POST /posts/uploads/poster { videoStoragePath, size }   a video's poster frame: a JPEG of up to 512 KB, for the
 *      member's own video → 200 { uploadUrl, posterPath }; the app PUTs it with Content-Type image/jpeg.
 * POST /posts/uploads/discard { postId, storagePath, mimeType }   removes an upload the member took out before
 *      posting (never one already in a post) → 200 { discarded: true }
 * POST /posts { category, body, audience?, poll?: { options }, photos?: { postId, items: [{ storagePath, mimeType,
 *      size, altText? }] }, groupId? }   a poll has no photos; `audience` is 'members' (default) or 'anyone'
 *      → 201 { post }  (the new post as the feed shows it)
 *      C1: `companyId?` publishes as that organization (with or without `groupId`), as the website's "Post as" does:
 *      400 "Choose who this post is from again." for an id that is not one; 403 not_permitted with the website's words
 *      when the member may no longer post for it. The 201 answer's `post.organization` is the organization.
 *      Batch 6: `mentionProfileIds?`, `organizationMentionIds?`: the members and organization pages tagged with "@"
 *      (ids from GET /mentions; the text carries "@Name"), checked and notified as on the website (mention-ids.ts).
 *      Batch 6: `media: { postId, items: [{ storagePath, mimeType, size, altText?, fileName?, pageCount? }] }` instead
 *      of `photos`, for a video or a PDF (or photos): every item goes through the website's check that the stored
 *      bytes really are the declared photo, video or PDF (and a PDF's page count), as the website does before posting.
 *      Batch 6: `taggedProfileIds?` on a photo (in `photos` or `media` items): up to 20 people tagged in it, ids from
 *      GET /posts/photo-tag-candidates; kept on photos only, and only people the member may tag (photo-tags.ts).
 *
 * Errors: 400 invalid_request (the website's words for what is wrong, or photos that did not upload), 403
 * content_blocked (the safety filter), 403 onboarding_required (a member who can't post yet), 429 rate_limited (the
 * website's posting quota), 404 not_found (the community is gone or archived), 403 not_permitted (not an active member
 * of the community, or a poster for someone else's video), 503 temporarily_unavailable (an upload could not be
 * signed or removed). Never 401 for these: the app signs out on 401.
 */
export type MobileCreatePostDependencies = {
  feedQueriesFor: (user: AwsVerifiedUser) => Pick<ReturnType<typeof createFeedQueries>, 'getPostById'>
  videos: MobileVideoUrls
  /** The website's signed upload (features/feed/media.ts createPendingPostMediaUpload). */
  createUpload: (input: { profileId: string; postId: string; mimeType: string; size: number }) => Promise<{ postId: string; storagePath: string; mimeType: string; size: number; uploadUrl: string }>
  /** The website's check that a pending upload is the member's own and really stored (verifyPendingPostMedia). */
  verifyUpload: (input: { profileId: string; postId: string; storagePath: string; mimeType: string; size: number; pageCount: number | null }) => Promise<void>
  /** Batch 6: the website's upload steps for a member known by id (features/feed/media-uploads.ts). */
  createUploads: (profileId: string, batch: CheckedPostMediaUploadBatch) => Promise<
    { ok: true; uploads: Array<{ postId: string; storagePath: string; mimeType: string; size: number; uploadUrl: string }> } | { ok: false; error: string }
  >
  createPosterUpload: (profileId: string, poster: CheckedPostVideoPosterUpload) => Promise<{ ok: true; uploadUrl: string; posterPath: string } | { ok: false; error: string }>
  discardUpload: (profileId: string, media: CheckedDiscardPendingPostMedia) => Promise<{ ok: true } | { ok: false; error: string }>
  /** The website's post service (features/feed/service.ts): each returns the new post's id. */
  createStandardPost: (actorId: string, post: {
    id?: string
    category: PostCategory
    body: string
    audience: PostAudience
    groupId?: string
    /** C1: publish as this organization (the service refuses with feed_organization_post_forbidden). */
    companyId?: string
    media?: Array<{ storagePath: string; mimeType: string; altText: string | null; position: number; fileName: string; pageCount: number | null }>
    mentionProfileIds?: string[]
    organizationMentionIds?: string[]
    /** Batch 6: the people tagged in each photo (the website's insertPhotoTags keeps only those who may be tagged). */
    photoTags?: Array<{ storagePath: string; profileIds: string[] }>
  }) => Promise<string>
  createPollPost: (actorId: string, post: {
    category: PostCategory
    body: string
    audience: PostAudience
    groupId?: string
    companyId?: string
    pollOptions: string[]
    mentionProfileIds?: string[]
    organizationMentionIds?: string[]
  }) => Promise<string>
  assessText: (texts: string[]) => AutomatedModerationAssessment
  moderationBlockMessage: () => string
  flagForReview: (targetType: 'post', targetId: string, assessment: AutomatedModerationAssessment) => Promise<void>
  messageForErrorCode: (code: string) => string
  newId: () => string
  /** iPhone videos (MOV) are accepted only while feed video conversion is switched on (off when left out). */
  videoConversionEnabled?: () => boolean
}

/** A post's text may be 5,000 characters of up to 4 bytes each, with its JSON around it. */
export const MOBILE_POST_BODY_MAX_BYTES = 32 * 1024

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
const PHOTOS_DID_NOT_UPLOAD = 'Your photos didn’t finish uploading. Add them again and post.'
const MEDIA_DID_NOT_UPLOAD = 'Your video or document didn’t finish uploading. Add it again and post.'
const MEDIA_TYPES: [PostUploadMime, ...PostUploadMime[]] = ['video/quicktime', ...(Object.keys(POST_MEDIA_MIME_EXTENSION) as PostMediaMime[])]
const MEDIA_LABEL: Record<PostUploadMime, string> = {
  'image/jpeg': 'photo', 'image/png': 'photo', 'image/webp': 'photo', 'video/mp4': 'video', 'video/webm': 'video', 'application/pdf': 'document', 'video/quicktime': 'video',
}
const QUOTA_CODES = new Set(['feed_post_rate_limited'])
/** The website's words (features/feed/actions.ts ORGANIZATION_POST_FORBIDDEN_MESSAGE and schemas.ts postAsCompanySchema). */
export const ORGANIZATION_POST_FORBIDDEN = 'You can no longer post for this organization. Choose "Yourself" under "Post as", or ask an organization admin for a content role.'
const CHOOSE_PUBLISHER_AGAIN = 'Choose who this post is from again.'

const uploadsBody = z.object({
  photos: z.array(z.object({
    mimeType: z.enum(PHOTO_TYPES),
    size: z.number().int().positive().max(POST_IMAGE_MAX_BYTES),
  })).min(1).max(POST_IMAGE_MAX_COUNT),
})

/** Batch 6: the website's batch rules decide the rest (checkPostMediaUploadBatch). */
const filesBody = z.object({
  postId: z.string().uuid().optional(),
  files: z.array(z.object({
    mimeType: z.string().max(100),
    size: z.number(),
    pageCount: z.number().nullable().optional(),
    durationSeconds: z.number().nullable().optional(),
    width: z.number().nullable().optional(),
    height: z.number().nullable().optional(),
  }).strict()).max(20),
}).strict()

const mediaItems = z.array(z.object({
  storagePath: z.string().min(1).max(500),
  mimeType: z.enum(MEDIA_TYPES),
  size: z.number().int().positive(),
  altText: z.string().max(300).optional(),
  fileName: z.string().trim().min(1).max(255).optional(),
  pageCount: z.number().int().positive().nullable().optional(),
  taggedProfileIds: z.unknown().optional(),
})).min(1).max(POST_IMAGE_MAX_COUNT)

const postBody = z.object({
  category: z.unknown(),
  body: z.unknown(),
  audience: z.unknown().optional(),
  groupId: z.unknown().optional(),
  companyId: z.unknown().optional(),
  poll: z.object({ options: z.array(z.unknown()).max(20) }).optional(),
  photos: z.object({
    postId: z.string().uuid(),
    items: z.array(z.object({
      storagePath: z.string().min(1).max(500),
      mimeType: z.enum(PHOTO_TYPES),
      size: z.number().int().positive(),
      altText: z.string().max(300).optional(),
      taggedProfileIds: z.unknown().optional(),
    })).min(1).max(POST_IMAGE_MAX_COUNT),
  }).optional(),
  media: z.object({ postId: z.string().uuid(), items: mediaItems }).optional(),
  mentionProfileIds: z.unknown().optional(),
  organizationMentionIds: z.unknown().optional(),
})

/** The website's words for too many people in a photo; anything else wrong with the tags asks for them again. */
function photoTagIssueMessage(issues: z.ZodError['issues']): string | null {
  const issue = issues.find((item) => item.path.includes('taggedProfileIds'))
  if (!issue) return null
  return issue.code === 'too_big' ? issue.message : 'Tag the people in your photos again.'
}

/** As the website's createPost: tags only on photos, and only photos someone is tagged in. */
function photoTagFields(media: Array<{ storagePath: string; mimeType: string; taggedProfileIds: string[] }>) {
  const photoTags = media.flatMap((item) => item.taggedProfileIds.length && item.mimeType.startsWith('image/')
    ? [{ storagePath: item.storagePath, profileIds: item.taggedProfileIds }]
    : [])
  return photoTags.length ? { photoTags } : {}
}

function errorCode(error: unknown) {
  return error instanceof Error ? error.message : ''
}

export function createMobileCreatePost(deps: MobileCreatePostDependencies) {
  const mediaPolicy = () => ({ convertibleVideos: deps.videoConversionEnabled?.() ?? false })
  function serviceFailure(error: unknown) {
    const code = errorCode(error)
    if (QUOTA_CODES.has(code)) return mobileError(429, 'rate_limited', deps.messageForErrorCode(code))
    if (code === 'feed_interaction_unavailable') {
      return mobileError(403, 'onboarding_required', 'Finish setting up your profile before you post.')
    }
    if (code === 'feed_group_unavailable') return mobileError(404, 'not_found', 'This community isn’t available.')
    if (code === 'feed_group_post_forbidden') return mobileError(403, 'not_permitted', 'Join this community to post in it.')
    if (code === 'feed_organization_post_forbidden') return mobileError(403, 'not_permitted', ORGANIZATION_POST_FORBIDDEN)
    return null
  }

  async function publishedPost(user: AwsVerifiedUser, postId: string): Promise<MobilePost | null> {
    const post: FeedPost | null = await deps.feedQueriesFor(user).getPostById(postId)
    if (!post) return null
    const [mobile] = await toMobilePosts([post], deps.videos)
    return mobile ?? null
  }

  const api = {
    /** POST /api/mobile/v1/posts/uploads */
    async uploads(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      if (body.body && typeof body.body === 'object' && 'files' in body.body) return api.fileUploads(user, body.body)
      const parsed = uploadsBody.safeParse(body.body)
      if (!parsed.success) {
        return mobileError(400, 'invalid_request', `Choose up to ${POST_IMAGE_MAX_COUNT} photos (JPEG, PNG or WebP), each up to 5 MB.`)
      }
      const postId = deps.newId()
      const uploads = await Promise.all(parsed.data.photos.map((photo) => deps.createUpload({ profileId: user.id, postId, mimeType: photo.mimeType, size: photo.size })))
      return mobileJson({
        postId,
        uploads: uploads.map((upload) => ({ storagePath: upload.storagePath, uploadUrl: upload.uploadUrl, mimeType: upload.mimeType, size: upload.size })),
      })
    },

    /** POST /api/mobile/v1/posts/uploads with `files` (batch 6): photos, one video or one PDF, by the website's rules. */
    async fileUploads(user: AwsVerifiedUser, input: unknown) {
      const shape = filesBody.safeParse(input)
      if (!shape.success) return mobileError(400, 'invalid_request', `Choose up to ${POST_IMAGE_MAX_COUNT} supported media files.`)
      // The website's composer sends a file name the signing step never uses; the app's stays on the device.
      const batch = checkPostMediaUploadBatch({
        ...(shape.data.postId ? { postId: shape.data.postId } : {}),
        files: shape.data.files.map((file) => ({
          mimeType: file.mimeType,
          size: file.size,
          fileName: 'media',
          pageCount: file.pageCount ?? null,
          ...(file.durationSeconds != null ? { durationSeconds: file.durationSeconds } : {}),
          ...(file.width != null ? { width: file.width } : {}),
          ...(file.height != null ? { height: file.height } : {}),
        })),
      }, mediaPolicy())
      if (!batch.ok) return mobileError(400, 'invalid_request', batch.error)
      const result = await deps.createUploads(user.id, batch)
      if (!result.ok) return mobileError(503, 'temporarily_unavailable', result.error)
      return mobileJson({
        postId: result.uploads[0]!.postId,
        uploads: result.uploads.map((upload) => ({ storagePath: upload.storagePath, uploadUrl: upload.uploadUrl, mimeType: upload.mimeType, size: upload.size })),
      })
    },

    /** POST /api/mobile/v1/posts/uploads/poster */
    async posterUpload(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const poster = checkPostVideoPosterUpload(body.body)
      if (!poster.ok) return mobileError(400, 'invalid_request', 'Choose a JPEG poster of up to 512 KB for your video.')
      if (poster.videoProfileId !== user.id) return mobileError(403, 'not_permitted', 'You can only add a poster to your own video.')
      const result = await deps.createPosterUpload(user.id, poster)
      if (!result.ok) return mobileError(503, 'temporarily_unavailable', result.error)
      return mobileJson({ uploadUrl: result.uploadUrl, posterPath: result.posterPath })
    },

    /** POST /api/mobile/v1/posts/uploads/discard */
    async discardUpload(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const media = checkDiscardPendingPostMedia(body.body, mediaPolicy())
      if (!media.ok) return mobileError(400, 'invalid_request', media.error)
      const result = await deps.discardUpload(user.id, media)
      if (!result.ok) {
        return result.error === POST_MEDIA_INVALID ? mobileError(400, 'invalid_request', result.error) : mobileError(503, 'temporarily_unavailable', result.error)
      }
      return mobileJson({ discarded: true })
    },

    /** POST /api/mobile/v1/posts */
    async create(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request, MOBILE_POST_BODY_MAX_BYTES)
      if (!body.ok) return body.response
      return api.createFromBody(user, body.body)
    },

    /** POST /api/mobile/v1/posts with the JSON body already read (the route also takes post edits: post-menu.ts). */
    async createFromBody(user: AwsVerifiedUser, input: unknown) {
      const shape = postBody.safeParse(input)
      if (!shape.success) return mobileError(400, 'invalid_request', 'Write something before posting.')
      const { poll, photos } = shape.data
      if (photos && shape.data.media) return mobileError(400, 'invalid_request', 'Send the photos once, as media.')
      if (poll && (photos || shape.data.media)) return mobileError(400, 'invalid_request', 'A poll can’t include photos.')
      const attached = shape.data.media ?? (photos ? { postId: photos.postId, items: photos.items.map((item) => ({ ...item, fileName: undefined, pageCount: null })) } : undefined)

      const parsed = createPostInputSchema.safeParse({
        mode: poll ? 'poll' : 'standard',
        category: shape.data.category,
        body: shape.data.body,
        audience: shape.data.audience,
        groupId: shape.data.groupId,
        companyId: shape.data.companyId,
        pollOptions: poll?.options ?? [],
        media: attached?.items.map((item, position) => ({
          postId: attached.postId,
          storagePath: item.storagePath,
          mimeType: item.mimeType,
          size: item.size,
          altText: item.altText ?? '',
          position,
          fileName: item.fileName ?? `${MEDIA_LABEL[item.mimeType]}-${position + 1}.${postUploadExtension(item.mimeType)}`,
          pageCount: item.pageCount ?? null,
          taggedProfileIds: item.taggedProfileIds,
        })),
        mentionProfileIds: shape.data.mentionProfileIds,
        organizationMentionIds: shape.data.organizationMentionIds,
      })
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        const field = issue?.path[0]
        const message = field === 'category'
          ? 'Choose a topic for your post.'
          : parsed.error.issues.some((item) => item.path[0] === 'companyId') ? CHOOSE_PUBLISHER_AGAIN
          : mentionIssueMessage(parsed.error.issues) ?? photoTagIssueMessage(parsed.error.issues) ?? issue?.message ?? 'Write something before posting.'
        return mobileError(400, 'invalid_request', message)
      }
      const data = parsed.data
      // Where the post goes and who it is from: a community and/or an organization, as on the website.
      const placement = {
        ...(data.groupId ? { groupId: data.groupId } : {}),
        ...(data.companyId ? { companyId: data.companyId } : {}),
      }
      const mentions = mentionFields(data)

      // The website checks the text before anything else, and stores nothing it refuses.
      const moderation = deps.assessText([
        data.body,
        ...(data.mode === 'poll' ? data.pollOptions : []),
        ...(data.media?.map((media) => media.altText) ?? []),
      ])
      if (moderation.decision === 'block') return mobileError(403, 'content_blocked', deps.moderationBlockMessage())

      let postId: string
      try {
        if (data.mode === 'poll') {
          postId = await deps.createPollPost(user.id, { category: data.category, body: data.body, audience: data.audience, ...placement, pollOptions: data.pollOptions, ...mentions })
        } else if (data.media?.length) {
          const id = data.media[0]!.postId
          try {
            for (const media of data.media) {
              await deps.verifyUpload({ profileId: user.id, postId: id, storagePath: media.storagePath, mimeType: media.mimeType, size: media.size, pageCount: media.pageCount })
            }
          } catch {
            const photosOnly = data.media.every((media) => media.mimeType.startsWith('image/'))
            return mobileError(400, 'invalid_request', photosOnly ? PHOTOS_DID_NOT_UPLOAD : MEDIA_DID_NOT_UPLOAD)
          }
          postId = await deps.createStandardPost(user.id, {
            id,
            category: data.category,
            body: data.body,
            audience: data.audience,
            ...placement,
            media: data.media.map((media) => ({
              storagePath: media.storagePath,
              mimeType: media.mimeType,
              altText: media.altText || null,
              position: media.position,
              fileName: media.fileName,
              pageCount: media.pageCount,
            })),
            ...mentions,
            ...photoTagFields(data.media),
          })
        } else {
          postId = await deps.createStandardPost(user.id, { category: data.category, body: data.body, audience: data.audience, ...placement, ...mentions })
        }
      } catch (error) {
        const failure = serviceFailure(error)
        if (failure) return failure
        throw error
      }
      await deps.flagForReview('post', postId, moderation)

      const post = await publishedPost(user, postId)
      if (!post) return mobileError(404, 'not_found', 'Your post was published but can’t be shown yet. Pull to refresh.')
      return mobileJson({ post }, { status: 201 })
    },
  }
  return api
}
