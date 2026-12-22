import { activateProfileFor } from '@/features/profiles/onboarding-activation'
import { getOnboardingSetupFor } from '@/features/profiles/queries'
import { checkUsernameAvailabilityFromAurora } from '@/features/profiles/username-availability'
import { changeUsernameFor } from '@/features/profiles/username-change'
import { ensureRoleCatalog } from '@/features/roles/catalog-runtime'
import { createMobileOnboarding } from './onboarding'
import { onboardingOptions } from './onboarding-options'

/**
 * Production wiring: every read and write is for the member behind the bearer token (never the website's cookie
 * session). The Terms acceptance is recorded with source 'app'.
 */
export const mobileOnboarding = createMobileOnboarding({
  setupFor: (user) => getOnboardingSetupFor(user),
  activate: (user, formData) => activateProfileFor(user, formData, 'app'),
  checkUsername: (profileId, username) => checkUsernameAvailabilityFromAurora(profileId, username),
  changeUsername: (user, username) => changeUsernameFor(user, username),
  options: async () => {
    await ensureRoleCatalog()
    return onboardingOptions()
  },
})
