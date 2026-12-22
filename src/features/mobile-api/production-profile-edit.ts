import { assessPlatformText, automatedModerationDetails } from '@/features/moderation/automated'
import { moderationRepository } from '@/features/moderation/repository'
import { getAwsOwnProfileFor } from '@/features/profiles/aws-queries'
import { updateProfileHeadlineWithAurora, updateProfileSummaryWithAurora } from '@/features/profiles/profile-inline-edit-service'
import { buildProfileMediaKey } from '@/features/profiles/profile-media'
import { profileMediaRepository } from '@/features/profiles/profile-media-repository'
import {
  createProfileCredentialRecord,
  createProfileExperienceRecord,
  deleteProfileCredentialRecord,
  deleteProfileExperienceRecord,
  getProfilePortfolio,
  updateProfileCredentialRecord,
  updateProfileExperienceRecord,
} from '@/features/profiles/profile-portfolio-repository'
import { refreshPeopleSuggestionsQuietly } from '@/features/ranking/people-refresh'
import { createMediaUploadUrl, deleteMediaObject, headMediaObject, readMediaObjectPrefix } from '@/lib/aws/storage'
import { prepareMediaForCdn } from '@/lib/media-cdn/prepare-media'
import { createMobileProfileEdit } from './profile-edit'

export const mobileProfileEdit = createMobileProfileEdit({
  ownProfile: getAwsOwnProfileFor,
  portfolio: getProfilePortfolio,
  updateHeadline: updateProfileHeadlineWithAurora,
  updateSummary: updateProfileSummaryWithAurora,
  assess: assessPlatformText,
  // As the website's profile sections: a "review" result goes to the moderators; the change is saved.
  flag: async (profileId, assessment) => {
    if (assessment.decision !== 'review' || !assessment.reason) return
    const details = automatedModerationDetails(assessment)
    if (!details) return
    try {
      await moderationRepository.flagContentAutomatically({ targetType: 'profile', targetId: profileId, reason: assessment.reason, details })
    } catch (error) {
      console.error('mobile_profile_automated_moderation_flag_failed', { profileId, message: error instanceof Error ? error.message : null })
    }
  },
  refreshSuggestions: refreshPeopleSuggestionsQuietly,
  experiences: {
    create: createProfileExperienceRecord,
    update: updateProfileExperienceRecord,
    remove: deleteProfileExperienceRecord,
  },
  credentials: {
    create: createProfileCredentialRecord,
    update: updateProfileCredentialRecord,
    remove: deleteProfileCredentialRecord,
  },
  photo: {
    newKey: (profileId, contentType) => buildProfileMediaKey(profileId, 'avatar', contentType),
    uploadUrl: (key, contentType, size) => createMediaUploadUrl({ key, contentType, contentLength: size }),
    head: async (key) => {
      const stored = await headMediaObject(key)
      return { contentType: stored.contentType, contentLength: stored.contentLength }
    },
    readPrefix: readMediaObjectPrefix,
    prepareForCdn: (key, contentType) => prepareMediaForCdn({ key, contentType }),
    replace: (profileId, key) => profileMediaRepository.replaceMediaPath(profileId, 'avatar', key),
    remove: deleteMediaObject,
  },
})
