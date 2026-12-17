import { flagAutomatedModeration } from '@/features/feed/automated-moderation-flag'
import { createPendingPostMediaUpload, verifyPendingPostMedia } from '@/features/feed/media'
import { feedQueriesFor } from '@/features/feed/queries'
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
  createStandardPost: createStandardPostWithAurora,
  createPollPost: createPollPostWithAurora,
  assessText: assessPlatformText,
  moderationBlockMessage,
  flagForReview: flagAutomatedModeration,
  messageForErrorCode: (code) => messageForErrorCode(code),
  newId: () => crypto.randomUUID(),
})
