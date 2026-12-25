import type { MentorApplicationState } from '@/features/learning/repository'
import type { CreatorVerificationState } from './application'

/**
 * Settings › Verifications: where each of the member's verifications stands, in the words the website's page shows.
 * Shared by that page and the app's /settings/verifications (batch 7). Client-safe: types only.
 */
export type VerificationStatus = 'not_applied' | 'under_review' | 'verified' | 'suspended' | 'action_required' | 'processing'

export const VERIFICATION_STATUS_LABELS: Record<VerificationStatus, string> = {
  not_applied: 'Not applied',
  under_review: 'Under review',
  verified: 'Verified',
  suspended: 'Suspended',
  action_required: 'Action required',
  processing: 'Approval processing',
}

/** Recruiter and Event Host verification. */
export function creatorVerificationStatus(state: CreatorVerificationState | null): VerificationStatus {
  if (!state) return 'not_applied'
  if (state.status === 'approved') return 'verified'
  if (state.status === 'pending') return 'under_review'
  if (state.status === 'suspended') return 'suspended'
  return 'action_required'
}

/** Trainer verification (a mentor application, then an approved trainer). */
export function trainerVerificationStatus(state: MentorApplicationState): VerificationStatus {
  if (state.kind === 'none') return 'not_applied'
  if (state.kind === 'mentor' && state.mentorStatus === 'active') return 'verified'
  if (state.kind === 'mentor' && state.mentorStatus === 'suspended') return 'suspended'
  if (state.kind === 'application' && state.status === 'pending') return 'under_review'
  if (state.kind === 'application' && (state.status === 'changes_requested' || state.status === 'rejected')) return 'action_required'
  return 'processing'
}
