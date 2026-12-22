import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { CrewInvitation, MemberInvitation, MemberSharing } from '@/features/learning/company-training/crew-repository'
import { consentWording, CrewError, crewRefusalMessage, type CrewRefusal } from '@/features/learning/company-training/crew-rules'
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
 */

export type MobileCompanyInvitation = Omit<MemberInvitation, 'companyLogoPath'> & { companyLogoUrl: string | null }

type FoundInvitation = { invitation: MemberInvitation; status: CrewInvitation['status']; open: boolean }

export type MobileCompanyTrainingDependencies = {
  invitationsForMember: (profileId: string) => Promise<MemberInvitation[]>
  sharingForMember: (profileId: string) => Promise<MemberSharing[]>
  invitationForMember: (profileId: string, invitationId: string) => Promise<FoundInvitation>
  accept: (profileId: string, invitationId: string) => Promise<MemberInvitation>
  decline: (profileId: string, invitationId: string) => Promise<MemberInvitation>
  withdraw: (profileId: string, companyId: string) => Promise<unknown>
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
  if (code === 'invitation_closed') return mobileError(409, 'conflict', message)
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
      const [invitations, sharing] = await Promise.all([deps.invitationsForMember(user.id), deps.sharingForMember(user.id)])
      return mobileJson({ invitations: await Promise.all(invitations.map(view)), sharing })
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
        consent: consentWording(found.invitation.companyName),
      })
    },

    async accept(user: AwsVerifiedUser, invitationId: string) {
      if (!uuid.safeParse(invitationId).success) return mobileError(404, 'not_found', crewRefusalMessage('invitation_not_found'))
      try {
        const invitation = await deps.accept(user.id, invitationId)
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
