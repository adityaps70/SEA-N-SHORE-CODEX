import { flagAutomatedModeration } from '@/features/feed/automated-moderation-flag'
import { feedQueriesFor } from '@/features/feed/queries'
import { repostPostWithAurora } from '@/features/feed/service'
import { postShareUrl } from '@/features/feed/share-message'
import { createProductionMessagingService } from '@/features/messaging/service'
import { assessPlatformText, moderationBlockMessage } from '@/features/moderation/automated'
import { getNetworkHubFor } from '@/features/network/queries'
import { messageForErrorCode } from '@/lib/errors/user-messages'
import { createMobileShare } from './share'
import { mobileVideoUrls } from './video-urls'

const messaging = createProductionMessagingService()

export const mobileShare = createMobileShare({
  feedQueriesFor,
  videos: mobileVideoUrls,
  repostPost: (actorId, sourcePostId, repost) => repost ? repostPostWithAurora(actorId, sourcePostId, repost) : repostPostWithAurora(actorId, sourcePostId),
  assessText: assessPlatformText,
  moderationBlockMessage,
  flagForReview: flagAutomatedModeration,
  messageForErrorCode: (code) => messageForErrorCode(code),
  networkHubFor: (user, tab, searchQuery) => getNetworkHubFor(user, tab, searchQuery),
  messaging: {
    startDirectConversation: (actorId, targetProfileId) => messaging.startDirectConversation(actorId, targetProfileId),
    sendMessage: (actorId, input) => messaging.sendMessage(actorId, input),
  },
  postShareUrl,
  newId: () => crypto.randomUUID(),
})
