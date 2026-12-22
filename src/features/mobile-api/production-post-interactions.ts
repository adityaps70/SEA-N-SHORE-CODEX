import { flagAutomatedModeration } from '@/features/feed/automated-moderation-flag'
import { feedQueriesFor } from '@/features/feed/queries'
import { feedRepository } from '@/features/feed/repository'
import {
  addPostCommentWithAurora,
  deleteCommentWithAurora,
  setCommentReactionWithAurora,
  setPostReactionWithAurora,
  updateCommentWithAurora,
} from '@/features/feed/service'
import { assessPlatformText, moderationBlockMessage } from '@/features/moderation/automated'
import { messageForErrorCode } from '@/lib/errors/user-messages'
import { createMobilePostInteractions } from './post-interactions'

export const mobilePostInteractions = createMobilePostInteractions({
  feedQueriesFor,
  setPostReaction: setPostReactionWithAurora,
  addComment: addPostCommentWithAurora,
  // Every comment action below takes the bearer member's id; none reads the website's cookie session.
  commentForInteraction: (actorId, commentId) => feedRepository.getCommentForInteraction(actorId, commentId),
  setCommentReaction: setCommentReactionWithAurora,
  updateComment: updateCommentWithAurora,
  deleteComment: deleteCommentWithAurora,
  assessText: assessPlatformText,
  moderationBlockMessage,
  flagForReview: flagAutomatedModeration,
  messageForErrorCode: (code) => messageForErrorCode(code),
})
