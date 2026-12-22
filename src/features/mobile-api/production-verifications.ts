import { learningRepository } from '@/features/learning/repository'
import { creatorVerificationRepository } from '@/features/verifications/repository'
import { siteOrigin } from '@/lib/site-url'
import { createMobileVerifications } from './verifications'

/** Bearer-bound: every read takes the id of the member behind the app's token (never the cookie session). */
export const mobileVerifications = createMobileVerifications({
  creatorState: (profileId, type) => creatorVerificationRepository.getState(profileId, type),
  trainerState: (profileId) => learningRepository.getMentorApplicationState(profileId),
  webUrl: (path) => new URL(path, siteOrigin()).toString(),
})
