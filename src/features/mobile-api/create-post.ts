import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { createFeedQueries } from '@/features/feed/queries'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import { POST_IMAGE_MAX_BYTES, POST_IMAGE_MAX_COUNT } from '@/features/feed/media-policy'
import { createPostInputSchema } from '@/features/feed/schemas'
import type { FeedPost, PostAudience, PostCategory } from '@/features/feed/types'
import { toMobilePosts, type MobilePost, type MobileVideoUrls } from './feed'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1): writing a post from the app, with the website's own feed code (features/feed): the website's
 * input rules (createPostInputSchema: 1–5,000 characters, a category, 2–6 distinct poll options of up to 120
 * characters, up to 10 photos), its safety filter on the text, poll options and photo descriptions, its media checks
 * (the photo must be the member's own pending upload, really stored, of the declared type and size), its per-member
 * posting quota and its post service. The app posts as the member (not as an organization). Batch 4: with `groupId`
 * the post goes into that community, with the website's rule that only its active members post there; a community post
 * is always for the community's members, whatever `audience` says (features/feed/service.ts audienceFor).
 *
 * POST /posts/uploads { photos: [{ mimeType, size }] }   1–10 JPEG, PNG or WebP photos of up to 5 MB
 *      → 200 { postId, uploads: [{ storagePath, uploadUrl, mimeType, size }] }
 *        The app PUTs each photo to its `uploadUrl` with that Content-Type, then sends the post with the `postId`.
 * POST /posts { category, body, audience?, poll?: { options }, photos?: { postId, items: [{ storagePath, mimeType,
 *      size, altText? }] }, groupId? }   a poll has no photos; `audience` is 'members' (default) or 'anyone'
 *      → 201 { post }  (the new post as the feed shows it)
 *
 * Errors: 400 invalid_request (the website's words for what is wrong, or photos that did not upload), 403
 * content_blocked (the safety filter), 403 onboarding_required (a member who can't post yet), 429 rate_limited (the
 * website's posting quota), 404 not_found (the community is gone or archived), 403 not_permitted (not an active member
 * of the community). Never 401 for these: the app signs out on 401.
 */
export type MobileCreatePostDependencies = {
  feedQueriesFor: (user: AwsVerifiedUser) => Pick<ReturnType<typeof createFeedQueries>, 'getPostById'>
  videos: MobileVideoUrls
  /** The website's signed upload (features/feed/media.ts createPendingPostMediaUpload). */
  createUpload: (input: { profileId: string; postId: string; mimeType: string; size: number }) => Promise<{ postId: string; storagePath: string; mimeType: string; size: number; uploadUrl: string }>
  /** The website's check that a pending upload is the member's own and really stored (verifyPendingPostMedia). */
  verifyUpload: (input: { profileId: string; postId: string; storagePath: string; mimeType: string; size: number; pageCount: null }) => Promise<void>
  /** The website's post service (features/feed/service.ts): each returns the new post's id. */
  createStandardPost: (actorId: string, post: {
    id?: string
    category: PostCategory
    body: string
    audience: PostAudience
    groupId?: string
    media?: Array<{ storagePath: string; mimeType: string; altText: string | null; position: number; fileName: string; pageCount: null }>
  }) => Promise<string>
  createPollPost: (actorId: string, post: { category: PostCategory; body: string; audience: PostAudience; groupId?: string; pollOptions: string[] }) => Promise<string>
  assessText: (texts: string[]) => AutomatedModerationAssessment
  moderationBlockMessage: () => string
  flagForReview: (targetType: 'post', targetId: string, assessment: AutomatedModerationAssessment) => Promise<void>
  messageForErrorCode: (code: string) => string
  newId: () => string
}

/** A post's text may be 5,000 characters of up to 4 bytes each, with its JSON around it. */
export const MOBILE_POST_BODY_MAX_BYTES = 32 * 1024

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
const EXTENSION: Record<(typeof PHOTO_TYPES)[number], string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const PHOTOS_DID_NOT_UPLOAD = 'Your photos didn’t finish uploading. Add them again and post.'
const QUOTA_CODES = new Set(['feed_post_rate_limited'])

const uploadsBody = z.object({
  photos: z.array(z.object({
    mimeType: z.enum(PHOTO_TYPES),
    size: z.number().int().positive().max(POST_IMAGE_MAX_BYTES),
  })).min(1).max(POST_IMAGE_MAX_COUNT),
})

const postBody = z.object({
  category: z.unknown(),
  body: z.unknown(),
  audience: z.unknown().optional(),
  groupId: z.unknown().optional(),
  poll: z.object({ options: z.array(z.unknown()).max(20) }).optional(),
  photos: z.object({
    postId: z.string().uuid(),
    items: z.array(z.object({
      storagePath: z.string().min(1).max(500),
      mimeType: z.enum(PHOTO_TYPES),
      size: z.number().int().positive(),
      altText: z.string().max(300).optional(),
    })).min(1).max(POST_IMAGE_MAX_COUNT),
  }).optional(),
})

function errorCode(error: unknown) {
  return error instanceof Error ? error.message : ''
}

export function createMobileCreatePost(deps: MobileCreatePostDependencies) {
  function serviceFailure(error: unknown) {
    const code = errorCode(error)
    if (QUOTA_CODES.has(code)) return mobileError(429, 'rate_limited', deps.messageForErrorCode(code))
    if (code === 'feed_interaction_unavailable') {
      return mobileError(403, 'onboarding_required', 'Finish setting up your profile before you post.')
    }
    if (code === 'feed_group_unavailable') return mobileError(404, 'not_found', 'This community isn’t available.')
    if (code === 'feed_group_post_forbidden') return mobileError(403, 'not_permitted', 'Join this community to post in it.')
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
      if (poll && photos) return mobileError(400, 'invalid_request', 'A poll can’t include photos.')

      const parsed = createPostInputSchema.safeParse({
        mode: poll ? 'poll' : 'standard',
        category: shape.data.category,
        body: shape.data.body,
        audience: shape.data.audience,
        groupId: shape.data.groupId,
        pollOptions: poll?.options ?? [],
        media: photos?.items.map((item, position) => ({
          postId: photos.postId,
          storagePath: item.storagePath,
          mimeType: item.mimeType,
          size: item.size,
          altText: item.altText ?? '',
          position,
          fileName: `photo-${position + 1}.${EXTENSION[item.mimeType]}`,
          pageCount: null,
        })),
        mentionProfileIds: [],
        organizationMentionIds: [],
      })
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        const field = issue?.path[0]
        const message = field === 'category' ? 'Choose a topic for your post.' : issue?.message ?? 'Write something before posting.'
        return mobileError(400, 'invalid_request', message)
      }
      const data = parsed.data
      const group = data.groupId ? { groupId: data.groupId } : {}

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
          postId = await deps.createPollPost(user.id, { category: data.category, body: data.body, audience: data.audience, ...group, pollOptions: data.pollOptions })
        } else if (data.media?.length) {
          const id = data.media[0]!.postId
          try {
            for (const media of data.media) {
              await deps.verifyUpload({ profileId: user.id, postId: id, storagePath: media.storagePath, mimeType: media.mimeType, size: media.size, pageCount: null })
            }
          } catch {
            return mobileError(400, 'invalid_request', PHOTOS_DID_NOT_UPLOAD)
          }
          postId = await deps.createStandardPost(user.id, {
            id,
            category: data.category,
            body: data.body,
            audience: data.audience,
            ...group,
            media: data.media.map((media) => ({
              storagePath: media.storagePath,
              mimeType: media.mimeType,
              altText: media.altText || null,
              position: media.position,
              fileName: media.fileName,
              pageCount: null,
            })),
          })
        } else {
          postId = await deps.createStandardPost(user.id, { category: data.category, body: data.body, audience: data.audience, ...group })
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
