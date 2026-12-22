import { flagAutomatedModeration } from '@/features/feed/automated-moderation-flag'
import { feedQueriesFor } from '@/features/feed/queries'
import {
  deletePostWithAurora,
  restoreDeletedPostWithAurora,
  setPostHiddenWithAurora,
  setPostSavedWithAurora,
  updatePostWithAurora,
} from '@/features/feed/service'
import { assessPlatformText, moderationBlockMessage } from '@/features/moderation/automated'
import { signalsRepository } from '@/features/signals/repository'
import { createMobilePostMenu } from './post-menu'
import { mobileCreatePost } from './production-create-post'
import { mobileVideoUrls } from './video-urls'

/**
 * The post menu for the member behind the bearer token: feed reads through feedQueriesFor(user), and the website's
 * services and mutes called with that member's id. Never the website's server actions (they read the cookie session).
 */
export const mobilePostMenu = createMobilePostMenu({
  feedQueriesFor,
  videos: mobileVideoUrls,
  createPost: (user, body) => mobileCreatePost.createFromBody(user, body),
  service: {
    updatePost: updatePostWithAurora,
    deletePost: deletePostWithAurora,
    restoreDeletedPost: restoreDeletedPostWithAurora,
    setSaved: setPostSavedWithAurora,
    setHidden: setPostHiddenWithAurora,
  },
  mutes: {
    muteProfile: (viewerId, profileId) => signalsRepository.muteProfile(viewerId, profileId),
    muteOrganization: (viewerId, companyId) => signalsRepository.muteOrganization(viewerId, companyId),
    unmuteTarget: (viewerId, target) => signalsRepository.unmuteTarget(viewerId, target),
  },
  assessText: assessPlatformText,
  moderationBlockMessage,
  flagForReview: flagAutomatedModeration,
})
