import { describe, expect, it } from 'vitest'
import { creatorVerificationStatus, trainerVerificationStatus, VERIFICATION_STATUS_LABELS } from './status'

describe('verification status (Settings › Verifications, website and app)', () => {
  it('maps a recruiter or event host verification as the page always has', () => {
    const base = { id: 'v', type: 'recruiter', source: 'self_service', application: null, submittedAt: 'x', reviewedAt: null, reviewNote: null } as const
    expect(creatorVerificationStatus(null)).toBe('not_applied')
    expect(['approved', 'pending', 'suspended', 'rejected'].map((status) => creatorVerificationStatus({ ...base, status } as never))).toEqual([
      'verified', 'under_review', 'suspended', 'action_required',
    ])
  })

  it('maps trainer verification as the page always has', () => {
    const application = (status: string) => ({ kind: 'application', status, applicationId: 'a', submittedAt: 'x', updatedAt: 'x', adminReviewNote: null, mentorId: null, mentorStatus: null }) as never
    const mentor = (mentorStatus: string) => ({ kind: 'mentor', status: 'approved', mentorStatus, applicationId: 'a', submittedAt: 'x', updatedAt: 'x', adminReviewNote: null, mentorId: 'm' }) as never
    expect(trainerVerificationStatus({ kind: 'none' })).toBe('not_applied')
    expect([mentor('active'), mentor('suspended'), application('pending'), application('changes_requested'), application('rejected'), application('approved')].map(trainerVerificationStatus)).toEqual([
      'verified', 'suspended', 'under_review', 'action_required', 'action_required', 'processing',
    ])
    expect(VERIFICATION_STATUS_LABELS.processing).toBe('Approval processing')
  })
})
