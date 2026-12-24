'use server'

import { getAwsNetworkProfiles } from '@/features/profiles/aws-queries'
import { searchMentionCandidatesWith, type MentionCandidate } from './mention-candidates'

export type { MemberMentionCandidate, MentionCandidate, OrganizationMentionCandidate } from './mention-candidates'

/** Members first, then organizations whose name matches; either list failing leaves the other. */
export async function searchMentionCandidates(query: string): Promise<MentionCandidate[]> {
  return searchMentionCandidatesWith(getAwsNetworkProfiles, query)
}
