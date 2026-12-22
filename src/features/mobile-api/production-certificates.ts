import { learnerCertificatePdf } from '@/features/learning/certificate-download'
import { certificateRepository } from '@/features/learning/certificate-repository'
import { siteOrigin } from '@/lib/site-url'
import { revalidatePath } from 'next/cache'
import { createMobileCertificates } from './certificates'

/** Bearer-bound: every repository call takes the id of the member behind the app's token. */
export const mobileCertificates = createMobileCertificates({
  listForLearner: (learnerId) => certificateRepository.listForLearner(learnerId),
  listForProfile: (profileId) => certificateRepository.listForProfile(profileId, { includeHidden: true }),
  pdf: (learnerId, enrollmentId) => learnerCertificatePdf(learnerId, enrollmentId),
  setHidden: async (learnerId, certificateId, hidden) => {
    await certificateRepository.setHiddenFromProfile(learnerId, certificateId, hidden)
    // As the website's action: the member's profile pages show the change at once.
    try {
      revalidatePath('/profile')
      revalidatePath('/people/[slug]', 'page')
    } catch {
      // Best effort.
    }
  },
  siteOrigin,
})
