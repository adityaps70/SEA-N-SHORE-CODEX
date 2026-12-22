import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { MentorApplicationState } from '@/features/learning/repository'
import type { CreatorVerificationState, CreatorVerificationType } from '@/features/verifications/application'
import {
  creatorVerificationStatus,
  trainerVerificationStatus,
  VERIFICATION_STATUS_LABELS,
  type VerificationStatus,
} from '@/features/verifications/status'
import { mobileJson } from './http'

/**
 * Mobile app (API v1, batch 7): Settings › Verifications, read-only. Where each of the member's verifications stands,
 * with the reviewer's note, in the website's words. Applying, updating and resubmitting stay on the website (`webUrl`):
 * recruiter verification is hiring and trainer verification is Learn Studio, both outside the app's plan.
 *
 * GET /settings/verifications   { verifications: MobileVerification[] }   recruiter, event host, trainer (in that order)
 */
export type MobileVerification = {
  type: 'recruiter' | 'event_host' | 'trainer'
  title: string
  description: string
  status: VerificationStatus
  statusLabel: string
  reviewNote: string | null
  submittedAt: string | null
  reviewedAt: string | null
  /** Where to apply or resubmit, when the member can. */
  canApply: boolean
  webUrl: string
}

export type MobileVerificationsDependencies = {
  creatorState: (profileId: string, type: CreatorVerificationType) => Promise<CreatorVerificationState | null>
  trainerState: (profileId: string) => Promise<MentorApplicationState>
  webUrl: (path: string) => string
}

const COPY = {
  recruiter: {
    title: 'Recruiter verification',
    description: 'For independent recruiters and crewing professionals who want to publish jobs under their personal professional identity.',
    path: '/settings/verifications/recruiter',
  },
  event_host: {
    title: 'Event Host verification',
    description: 'For independent organizers who want to publish maritime webinars, workshops, conferences or professional community events personally.',
    path: '/settings/verifications/event-host',
  },
  trainer: {
    title: 'Trainer verification',
    description: 'For maritime trainers and instructors who want to publish courses under their personal identity.',
    path: '/learn/teach',
  },
} as const

export function createMobileVerifications(deps: MobileVerificationsDependencies) {
  function creator(type: 'recruiter' | 'event_host', state: CreatorVerificationState | null): MobileVerification {
    const status = creatorVerificationStatus(state)
    return {
      type,
      title: COPY[type].title,
      description: COPY[type].description,
      status,
      statusLabel: VERIFICATION_STATUS_LABELS[status],
      reviewNote: state?.reviewNote ?? null,
      submittedAt: state?.submittedAt ?? null,
      reviewedAt: state?.reviewedAt ?? null,
      canApply: !state || state.status === 'rejected',
      webUrl: deps.webUrl(COPY[type].path),
    }
  }

  function trainer(state: MentorApplicationState): MobileVerification {
    const status = trainerVerificationStatus(state)
    return {
      type: 'trainer',
      title: COPY.trainer.title,
      description: COPY.trainer.description,
      status,
      statusLabel: VERIFICATION_STATUS_LABELS[status],
      reviewNote: state.kind === 'none' ? null : state.adminReviewNote,
      submittedAt: state.kind === 'none' ? null : state.submittedAt,
      reviewedAt: null,
      canApply: state.kind === 'none' || (state.kind === 'application' && (state.status === 'changes_requested' || state.status === 'rejected')),
      webUrl: deps.webUrl(COPY.trainer.path),
    }
  }

  return {
    async list(user: AwsVerifiedUser) {
      const [recruiter, eventHost, mentor] = await Promise.all([
        deps.creatorState(user.id, 'recruiter'),
        deps.creatorState(user.id, 'event_host'),
        deps.trainerState(user.id),
      ])
      return mobileJson({ verifications: [creator('recruiter', recruiter), creator('event_host', eventHost), trainer(mentor)] })
    },
  }
}
