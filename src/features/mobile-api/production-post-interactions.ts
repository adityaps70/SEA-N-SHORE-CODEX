import { flagAutomatedModeration } from '@/features/feed/automated-moderation-flag'
import { feedQueriesFor } from '@/features/feed/queries'
import { addPostCommentWithAurora, setPostReactionWithAurora } from '@/features/feed/service'
import { assessPlatformText, moderationBlockMessage } from '@/features/moderation/automated'
import { messageForErrorCode } from '@/lib/errors/user-messages'
import { createMobilePostInteractions } from './post-interactions'

export const mobilePostInteractions = createMobilePostInteractions({
  feedQueriesFor,
  setPostReaction: setPostReactionWithAurora,
  addComment: addPostCommentWithAurora,
  assessText: assessPlatformText,
  moderationBlockMessage,
  flagForReview: flagAutomatedModeration,
  messageForErrorCode: (code) => messageForErrorCode(code),
})
