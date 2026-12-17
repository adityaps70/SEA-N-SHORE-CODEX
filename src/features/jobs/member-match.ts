import { scoreJobForMember } from '@/features/ranking/job-match'
import { scoreJobMatch } from './matching'
import type { JobCandidateProfile, JobListing, JobMatchResult } from './types'

/**
 * A member's match for one job, as the website's job list and job page work it out: matching v2 (bands, eligibility)
 * when the jobs ranking switch is on for them, else round 12. `gateMatch` is always the round-12 match the Apply
 * button's minimum-match gate is enforced with. No profile: no match.
 *
 * Shared by features/jobs/queries (the website) and features/mobile-api/jobs (the app), so both show the same match.
 */
export function memberJobMatch(
  job: JobListing,
  profile: JobCandidateProfile | null,
  v2: boolean,
): { match: JobMatchResult | null; gateMatch: JobMatchResult | null } {
  if (!profile) return { match: null, gateMatch: null }
  if (v2) return scoreJobForMember(job, profile)
  const gateMatch = scoreJobMatch(job, profile)
  return { match: gateMatch, gateMatch }
}
