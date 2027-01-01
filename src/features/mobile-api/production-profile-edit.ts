import { assessPlatformText, automatedModerationDetails } from '@/features/moderation/automated'
import { moderationRepository } from '@/features/moderation/repository'
import { getAwsOwnProfileFor } from '@/features/profiles/aws-queries'
import { organizationLinkRepository } from '@/features/profiles/organization-link-repository'
import { createOrganizationSearchService } from '@/features/profiles/organization-search-service'
import { buildProfileCvPdf } from '@/features/profiles/profile-cv-pdf'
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
import {
  updateProfileAboutSectionFor,
  updateProfileGoalsSectionFor,
  updateProfileIdentitySectionFor,
  updateProfileProfessionalSectionFor,
} from '@/features/profiles/profile-section-updates'
import { createUnclaimedOrganizationFor } from '@/features/organizations/unclaimed-organization-service'
import { refreshPeopleSuggestionsQuietly } from '@/features/ranking/people-refresh'
import { ensureRoleCatalog } from '@/features/roles/catalog-runtime'
import { taxonomyOptions } from '@/features/taxonomy/components/taxonomy-datalist'
import { createMediaUploadUrl, deleteMediaObject, headMediaObject, readMediaObjectPrefix } from '@/lib/aws/storage'
import { prepareMediaForCdn } from '@/lib/media-cdn/prepare-media'
import { siteOrigin } from '@/lib/site-url'
import { onboardingOptions } from './onboarding-options'
import { createMobileProfileEdit } from './profile-edit'

/** The website's organization picker search (app/api/profile/organization-search), with its own 60-a-minute window. */
const organizationSearch = createOrganizationSearchService({ repository: organizationLinkRepository })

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
  // Part B1: the cover, with the website's key and column (profile-media-service.ts).
  cover: {
    newKey: (profileId, contentType) => buildProfileMediaKey(profileId, 'cover', contentType),
    replace: (profileId, key) => profileMediaRepository.replaceMediaPath(profileId, 'cover', key),
  },
  // Parts B2 and B3: the website's profile cards' rules and writes, for the bearer member (no cookie session).
  sections: {
    identity: (user, profile, form) => updateProfileIdentitySectionFor(user, profile, form),
    about: (user, profile, form) => updateProfileAboutSectionFor(user, profile, form),
    professional: (user, profile, form) => updateProfileProfessionalSectionFor(user, profile, form),
    goals: (user, profile, form) => updateProfileGoalsSectionFor(user, profile, form),
  },
  organizationSearch: (profileId, query) => organizationSearch.search(profileId, query),
  taxonomyOptions,
  // 25 Dec: the role pickers' lists, from the live rank list (as GET /onboarding sends them).
  roleOptions: async () => {
    await ensureRoleCatalog()
    const { personas, departmentsByPersona, departments, cadetStages, cadetCourses, otherRoleTextMax } = onboardingOptions()
    return { personas, departmentsByPersona, departments, cadetStages, cadetCourses, otherRoleTextMax }
  },
  ensureRoleCatalog,
  // 25 Dec (B6): the website's "Add your organization" (unclaimed-organization-actions.ts calls the same function for
  // the cookie member), for the member behind the token.
  addOrganization: (profileId, input) => createUnclaimedOrganizationFor(profileId, input),
  // Part B5: the website's CV (app/api/profile/cv/route.ts reads the same profile and portfolio from the cookie session).
  cvPdf: (input) => buildProfileCvPdf(input),
  siteOrigin,
})
