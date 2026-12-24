/**
 * Who a member can tag with "@" in a post or comment (moved unchanged from the website's server action in
 * ./mention-actions.ts, which now calls it): the people search and the mentionable organizations (round 9B).
 */
import { organizationMentionSearchRepository } from '@/features/organizations/mention-search-repository'

export type MemberMentionCandidate = {
  kind: 'member'
  id: string
  slug: string
  fullName: string
  avatarUrl: string | null
  headline: string | null
  rank: string | null
  currentCompany: string | null
}

/** A verified or claimed organization page (round 9B); `id` is the company id. */
export type OrganizationMentionCandidate = {
  kind: 'organization'
  id: string
  slug: string
  name: string
  logoUrl: string | null
  /** Organization type and location, e.g. "Ship manager · Chennai". */
  subtitle: string | null
}

export type MentionCandidate = MemberMentionCandidate | OrganizationMentionCandidate

const MEMBER_LIMIT = 8
const ORGANIZATION_LIMIT = 5

/** The website's people search for the signed-in member (getAwsNetworkProfiles, or profileQueriesFor(user)'s). */
export type MentionNetworkProfiles = (limit: number, query: string) => Promise<Array<{
  id: string
  slug: string
  fullName: string
  avatarUrl?: string | null
  headline: string | null
  rank: string | null
  currentCompany: string | null
}>>

async function memberCandidates(networkProfiles: MentionNetworkProfiles, query: string): Promise<MemberMentionCandidate[]> {
  try {
    const profiles = await networkProfiles(MEMBER_LIMIT, query)
    return profiles.slice(0, MEMBER_LIMIT).map((profile) => ({
      kind: 'member' as const,
      id: profile.id,
      slug: profile.slug,
      fullName: profile.fullName,
      avatarUrl: profile.avatarUrl ?? null,
      headline: profile.headline,
      rank: profile.rank,
      currentCompany: profile.currentCompany,
    }))
  } catch {
    return []
  }
}

async function organizationCandidates(query: string): Promise<OrganizationMentionCandidate[]> {
  if (!query) return []
  try {
    const organizations = await organizationMentionSearchRepository.searchMentionableOrganizations(query, ORGANIZATION_LIMIT)
    return organizations.map((organization) => ({
      kind: 'organization' as const,
      id: organization.id,
      slug: organization.slug,
      name: organization.name,
      logoUrl: organization.logoUrl,
      subtitle: organization.subtitle,
    }))
  } catch {
    return []
  }
}

/**
 * Members first, then organizations whose name matches; either list failing leaves the other. The member search is
 * the signed-in member's (blocks and privacy applied): the website passes its cookie-session search, the mobile API
 * the bearer member's.
 */
export async function searchMentionCandidatesWith(networkProfiles: MentionNetworkProfiles, query: string): Promise<MentionCandidate[]> {
  const normalized = query.trim().slice(0, 80)
  const [members, organizations] = await Promise.all([memberCandidates(networkProfiles, normalized), organizationCandidates(normalized)])
  return [...members, ...organizations]
}
