import { getAwsOwnProfileFor } from '@/features/profiles/aws-queries'
import { privacyPreferences } from '@/features/profiles/privacy-preferences'
import { savePrivacyChoiceFor, savePrivacyPreferenceFor } from '@/features/profiles/privacy-settings'
import { createMobilePrivacy } from './privacy'

/** Production wiring: every read and save is for the member behind the bearer token (never the cookie session). */
export const mobilePrivacy = createMobilePrivacy({
  preferences: (profileId) => privacyPreferences.get(profileId),
  choices: (profileId) => privacyPreferences.getChoices(profileId),
  persona: async (user) => (await getAwsOwnProfileFor(user))?.persona ?? null,
  savePreference: (profileId, key, value) => savePrivacyPreferenceFor(profileId, key, value),
  saveChoice: (profileId, key, value) => savePrivacyChoiceFor(profileId, key, value),
})
