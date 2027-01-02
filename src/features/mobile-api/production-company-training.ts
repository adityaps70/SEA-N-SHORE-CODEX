import { crewRepository } from '@/features/learning/company-training/crew-repository'
import { staffCoursesRepository } from '@/features/learning/company-training/staff-courses-repository'
import { trainingRepository } from '@/features/learning/company-training/training-repository'
import { createMediaImageSrc } from '@/lib/images/media-image-src'
import { revalidatePath } from 'next/cache'
import { createMobileCompanyTraining } from './company-training'

/** As the website's crew actions: My Learning and the company's training page show the change at once. */
async function refresh(companyId: string) {
  try {
    revalidatePath('/learn/my-learning')
    revalidatePath('/learn')
    const slug = await trainingRepository.companySlug(companyId).catch(() => null)
    if (slug) revalidatePath(`/organizations/${slug}/training`)
  } catch {
    // Best effort.
  }
}

/** Bearer-bound: every repository call takes the id of the member behind the app's token (never the cookie session). */
export const mobileCompanyTraining = createMobileCompanyTraining({
  invitationsForMember: (profileId) => crewRepository.invitationsForMember(profileId),
  sharingForMember: (profileId) => crewRepository.sharingForMember(profileId),
  invitationForMember: (profileId, invitationId) => crewRepository.invitationForMember(profileId, invitationId),
  accept: async (profileId, invitationId, shownVersion) => {
    const invitation = await crewRepository.accept(profileId, invitationId, shownVersion)
    await refresh(invitation.companyId)
    return invitation
  },
  decline: async (profileId, invitationId) => {
    const invitation = await crewRepository.decline(profileId, invitationId)
    await refresh(invitation.companyId)
    return invitation
  },
  withdraw: async (profileId, companyId) => {
    await crewRepository.withdraw(profileId, companyId)
    await refresh(companyId)
  },
  staffTrainingForMember: (profileId) => staffCoursesRepository.staffTrainingForMember(profileId),
  acceptNewConsent: async (profileId, companyId) => {
    await staffCoursesRepository.acceptNewConsent(profileId, companyId)
    await refresh(companyId)
  },
  startStaffCourse: (profileId, courseId) => staffCoursesRepository.startStaffCourse(profileId, courseId),
  sign: createMediaImageSrc,
})
