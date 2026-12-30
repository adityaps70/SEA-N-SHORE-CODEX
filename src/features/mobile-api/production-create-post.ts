import { flagAutomatedModeration } from '@/features/feed/automated-moderation-flag'
import { createPendingPostMediaUpload, verifyPendingPostMedia } from '@/features/feed/media'
import { createPostMediaUploadsFor, createPostVideoPosterUploadFor, discardPendingPostMediaFor } from '@/features/feed/media-uploads'
import { feedQueriesFor } from '@/features/feed/queries'
import { feedVideoConversionEnabled } from '@/features/feed/video-conversion-switch'
import { createPollPostWithAurora, createStandardPostWithAurora } from '@/features/feed/service'
import { assessPlatformText, moderationBlockMessage } from '@/features/moderation/automated'
import { messageForErrorCode } from '@/lib/errors/user-messages'
import { createMobileCreatePost } from './create-post'
import { mobileVideoUrls } from './video-urls'

export const mobileCreatePost = createMobileCreatePost({
  feedQueriesFor,
  videos: mobileVideoUrls,
  createUpload: createPendingPostMediaUpload,
  verifyUpload: verifyPendingPostMedia,
  createUploads: createPostMediaUploadsFor,
  // The member's own video only: the website's administrator backfill reads the cookie session's admin sign-in.
  createPosterUpload: (profileId, poster) => createPostVideoPosterUploadFor(profileId, poster),
  discardUpload: discardPendingPostMediaFor,
  createStandardPost: createStandardPostWithAurora,
  createPollPost: createPollPostWithAurora,
  assessText: assessPlatformText,
  moderationBlockMessage,
  flagForReview: flagAutomatedModeration,
  messageForErrorCode: (code) => messageForErrorCode(code),
  newId: () => crypto.randomUUID(),
  videoConversionEnabled: () => feedVideoConversionEnabled(),
})
