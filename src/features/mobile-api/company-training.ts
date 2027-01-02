import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { CrewInvitation, MemberInvitation, MemberSharing } from '@/features/learning/company-training/crew-repository'
import { consentWording, CrewError, crewRefusalMessage, stopSharingWording, type CrewRefusal } from '@/features/learning/company-training/crew-rules'
import { isCompanyTrainingConsentVersion, PRIVATE_TRAINING_CONSENT_VERSION, type CompanyTrainingConsentVersion } from '@/features/learning/company-training/private-training-rules'
import { StaffCourseError, staffCourseRefusalMessage, type StaffTraining } from '@/features/learning/company-training/staff-courses-repository'
import {
  companyTrainingErrorMessage,
  invitationAcceptedMessage,
  invitationDeclinedMessage,
  MEMBER_ANSWER_FAILED,
  STOPPED_SHARING_MESSAGE,
} from '@/features/learning/company-training/member-answers'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1, batch 8): company crew training, the member's side (D3). A company invites a member by their
 * verified email to give them course seats; accepting is the member's consent to share, for the courses the company
 * assigns them, their progress and those certificates, and nothing else. Only the member the invitation was sent to can
 * answer it. The company side (inviting, seats, buying seats) stays on the website.
 *
 * GET  /learn/company-training                         { invitations: MobileCompanyInvitation[], sharing: MemberSharing[] }
 * GET  /learn/company-invitations/:id                  { invitation, status, open, consent }
 * POST /learn/company-invitations/:id/accept           { message }
 * POST /learn/company-invitations/:id/decline          { message }
 * POST /learn/company-training/:companyId/stop-sharing { message }
 *
 * Private training (29 Dec 2026), fields added only:
 * GET  /learn/company-training                         + staffTraining: StaffTraining[]; each sharing entry + stopSharingWording
 * POST /learn/company-training/:companyId/accept-terms { message }   (staff who accepted v1 accept v2, once)
 * POST /learn/staff-courses/:courseId/start            { message, slug } (a free enrolment in a staff-only course)
 *
 * Consent version (owner review, 2 Jan 2027), fields added only:
 * GET  /learn/company-invitations/:id                  + consentVersion: the version `consent` shows ('company-training-v1'
 *                                                        while the organization's private training is off, v2 while open)
 * POST /learn/company-invitations/:id/accept           body { consentVersion }: send the version the member was shown.
 *                                                        409 conflict when the terms changed; re-read the invitation.
 *                                                        Builds that send no body keep working (the current version).
 */

export type MobileCompanyInvitation = Omit<MemberInvitation, 'companyLogoPath'> & { companyLogoUrl: string | null }

type FoundInvitation = { invitation: MemberInvitation; status: CrewInvitation['status']; open: boolean; consentVersion: CompanyTrainingConsentVersion }

export type MobileCompanyTrainingDependencies = {
  invitationsForMember: (profileId: string) => Promise<MemberInvitation[]>
  sharingForMember: (profileId: string) => Promise<MemberSharing[]>
  invitationForMember: (profileId: string, invitationId: string) => Promise<FoundInvitation>
  accept: (profileId: string, invitationId: string, shownVersion: CompanyTrainingConsentVersion | null) => Promise<MemberInvitation>
  decline: (profileId: string, invitationId: string) => Promise<MemberInvitation>
  withdraw: (profileId: string, companyId: string) => Promise<unknown>
  staffTrainingForMember: (profileId: string) => Promise<StaffTraining[]>
  acceptNewConsent: (profileId: string, companyId: string) => Promise<unknown>
  startStaffCourse: (profileId: string, courseId: string) => Promise<{ slug: string; alreadyEnrolled: boolean }>
  /** A signed address for an organisation logo. */
  sign: (path: string) => Promise<string>
}

const uuid = z.string().uuid()

/** The repository's refusal code, when it is one. */
function crewCode(error: unknown): CrewRefusal | null {
  return error instanceof CrewError ? error.code : null
}

function refusal(error: unknown, fallback: string) {
  const code = crewCode(error)
  const message = companyTrainingErrorMessage(error, fallback)
  if (code === 'invitation_not_found' || code === 'crew_member_not_found') return mobileError(404, 'not_found', message)
  if (code === 'invitation_other_email') return mobileError(403, 'not_permitted', message)
  if (code === 'invitation_closed' || code === 'consent_changed') return mobileError(409, 'conflict', message)
  if (message !== fallback) return mobileError(409, 'conflict', message)
  return mobileError(500, 'server_error', message)
}

export function createMobileCompanyTraining(deps: MobileCompanyTrainingDependencies) {
  const logo = (path: string | null) => (path ? deps.sign(path).catch(() => null) : Promise.resolve(null))
  const view = async ({ companyLogoPath, ...invitation }: MemberInvitation): Promise<MobileCompanyInvitation> => ({
    ...invitation, companyLogoUrl: await logo(companyLogoPath),
  })

  return {
    async overview(user: AwsVerifiedUser) {
      const [invitations, sharing, staffTraining] = await Promise.all([
        deps.invitationsForMember(user.id),
        deps.sharingForMember(user.id),
        deps.staffTrainingForMember(user.id),
      ])
      return mobileJson({
        invitations: await Promise.all(invitations.map(view)),
        sharing: sharing.map((entry) => ({ ...entry, stopSharingWording: stopSharingWording(entry.companyName) })),
        // The updated (v2) terms only while the organization's private training is open, as on the website.
        staffTraining: staffTraining.map((entry) => ({ ...entry, consent: entry.needsNewConsent && entry.open ? consentWording(entry.companyName, PRIVATE_TRAINING_CONSENT_VERSION) : null })),
      })
    },

    async invitation(user: AwsVerifiedUser, invitationId: string) {
      if (!uuid.safeParse(invitationId).success) return mobileError(404, 'not_found', crewRefusalMessage('invitation_not_found'))
      let found: FoundInvitation
      try {
        found = await deps.invitationForMember(user.id, invitationId)
      } catch (error) {
        if (crewCode(error)) return refusal(error, crewRefusalMessage('invitation_not_found'))
        throw error
      }
      return mobileJson({
        invitation: await view(found.invitation),
        status: found.status,
        open: found.open,
        consent: consentWording(found.invitation.companyName, found.consentVersion),
        consentVersion: found.consentVersion,
      })
    },

    /** `body`: the request's JSON, if any. `consentVersion` in it is the version of the terms the member was shown. */
    async accept(user: AwsVerifiedUser, invitationId: string, body: unknown = null) {
      if (!uuid.safeParse(invitationId).success) return mobileError(404, 'not_found', crewRefusalMessage('invitation_not_found'))
      const sent = body && typeof body === 'object' && 'consentVersion' in body ? (body as { consentVersion: unknown }).consentVersion : undefined
      if (sent !== undefined && sent !== null && !isCompanyTrainingConsentVersion(sent)) {
        return mobileError(409, 'conflict', crewRefusalMessage('consent_changed'))
      }
      try {
        const invitation = await deps.accept(user.id, invitationId, sent ?? null)
        return mobileJson({ message: invitationAcceptedMessage(invitation.companyName) })
      } catch (error) {
        return refusal(error, MEMBER_ANSWER_FAILED.accept)
      }
    },

    async decline(user: AwsVerifiedUser, invitationId: string) {
      if (!uuid.safeParse(invitationId).success) return mobileError(404, 'not_found', crewRefusalMessage('invitation_not_found'))
      try {
        const invitation = await deps.decline(user.id, invitationId)
        return mobileJson({ message: invitationDeclinedMessage(invitation.companyName) })
      } catch (error) {
        return refusal(error, MEMBER_ANSWER_FAILED.decline)
      }
    },

    async acceptTerms(user: AwsVerifiedUser, companyId: string) {
      if (!uuid.safeParse(companyId).success) return mobileError(404, 'not_found', staffCourseRefusalMessage('staff_member_not_found'))
      try {
        await deps.acceptNewConsent(user.id, companyId)
        return mobileJson({ message: 'Thank you. You can open its staff courses now.' })
      } catch (error) {
        if (error instanceof StaffCourseError) {
          const message = staffCourseRefusalMessage(error.code)
          return error.code === 'staff_training_closed' ? mobileError(409, 'conflict', message) : mobileError(404, 'not_found', message)
        }
        return mobileError(500, 'server_error', 'We could not save your answer. Please try again.')
      }
    },

    async startStaffCourse(user: AwsVerifiedUser, courseId: string) {
      if (!uuid.safeParse(courseId).success) return mobileError(404, 'not_found', staffCourseRefusalMessage('staff_course_not_found'))
      try {
        const started = await deps.startStaffCourse(user.id, courseId)
        return mobileJson({ message: started.alreadyEnrolled ? 'Opening the course…' : 'Course added to My Learning.', slug: started.slug })
      } catch (error) {
        if (error instanceof StaffCourseError) {
          const message = staffCourseRefusalMessage(error.code)
          return error.code === 'staff_course_not_found' ? mobileError(404, 'not_found', message) : mobileError(409, 'conflict', message)
        }
        return mobileError(500, 'server_error', 'We could not open this course. Please try again.')
      }
    },

    async stopSharing(user: AwsVerifiedUser, companyId: string) {
      if (!uuid.safeParse(companyId).success) return mobileError(404, 'not_found', crewRefusalMessage('crew_member_not_found'))
      try {
        await deps.withdraw(user.id, companyId)
        return mobileJson({ message: STOPPED_SHARING_MESSAGE })
      } catch (error) {
        return refusal(error, MEMBER_ANSWER_FAILED.stopSharing)
      }
    },
  }
}
