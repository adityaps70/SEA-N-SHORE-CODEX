import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { RelationshipState } from '@/features/network/types'
import type { ProfileNetworkSummary } from '@/features/profiles/profile-network-links'
import type { createAwsProfileQueries } from '@/features/profiles/aws-queries'
import type { PublicProfile } from '@/features/profiles/types'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1): GET /api/mobile/v1/profiles/:slug, a member's profile read with the website's own code
 * (features/profiles), so it is missing exactly when the website's is: suspended, deleting or not yet onboarded
 * accounts, and either member having blocked the other. The website's public profile carries no contact details;
 * only the fields listed here leave the server.
 *
 * GET /profiles/:slug → { profile, relationship, network }
 *   relationship (batch 3): the viewer's connection and follow state with this member, as the website's profile buttons
 *     show it (Connect, Pending, Accept, Connected; Follow/Following); null on the viewer's own profile. connectionId is
 *     what POST /network/actions takes to withdraw, accept, decline or remove.
 *   network (batch 3): the counts under the website's profile header (connections, followers, following) and whether
 *     the viewer may open the lists (the member's "Who can see my connections" choice); null if they can't be read,
 *     as the website then shows none.
 */
export type MobileProfileRelationship = {
  following: boolean
  connection:
    | { kind: 'none'; connectionId: null }
    | { kind: 'incoming_pending' | 'outgoing_pending' | 'connected'; connectionId: string }
}

export type MobileProfileNetwork = {
  connections: number
  followers: number
  following: number
  isOwner: boolean
  canViewLists: boolean
}
export type MobileProfile = {
  id: string
  slug: string
  fullName: string
  headline: string | null
  summary: string | null
  rank: string | null
  location: string | null
  avatarUrl: string | null
  coverUrl: string | null
  currentCompany: { name: string; organizationSlug: string | null } | null
  currentVessel: string | null
  sailingExperienceYears: number | null
  vesselTypes: string[]
  tradingAreas: string[]
  skills: string[]
  isViewer: boolean
}

export function toMobileProfile(profile: PublicProfile, viewerId: string): MobileProfile {
  return {
    id: profile.id,
    slug: profile.slug,
    fullName: profile.fullName,
    headline: profile.headline,
    summary: profile.summary,
    rank: profile.rank,
    location: profile.location,
    avatarUrl: profile.avatarUrl ?? null,
    coverUrl: profile.coverUrl ?? null,
    currentCompany: profile.currentCompany
      ? { name: profile.currentCompany, organizationSlug: profile.currentOrganization?.slug ?? null }
      : null,
    currentVessel: profile.currentVessel,
    sailingExperienceYears: profile.sailingExperienceYears,
    vesselTypes: [...profile.vesselTypes],
    tradingAreas: [...profile.tradingAreas],
    skills: [...profile.skills],
    isViewer: profile.id === viewerId,
  }
}

export function toMobileProfileRelationship(state: RelationshipState): MobileProfileRelationship {
  return { following: state.following, connection: { ...state.connection } }
}

export function toMobileProfileNetwork(summary: ProfileNetworkSummary): MobileProfileNetwork {
  return {
    connections: summary.counts.connections,
    followers: summary.counts.followers,
    following: summary.counts.following,
    isOwner: summary.isOwner,
    canViewLists: summary.canViewLists,
  }
}

export function createMobileProfiles(dependencies: {
  profileQueriesFor: (user: AwsVerifiedUser) => Pick<ReturnType<typeof createAwsProfileQueries>, 'getAwsPublicProfileBySlug'>
  /** The website's getRelationshipState, for the member behind the token (getRelationshipStateFor). */
  relationshipFor: (user: AwsVerifiedUser, targetId: string) => Promise<RelationshipState>
  /** The website's getProfileNetworkSummary(viewerId, profileId). */
  networkSummary: (viewerId: string, profileId: string) => Promise<ProfileNetworkSummary | null>
}) {
  return {
    async bySlug(user: AwsVerifiedUser, slug: string) {
      // Passed as the website's /people/[slug] page passes it; only absurd lengths are refused before the database.
      if (!slug || slug.length > 100) return mobileError(404, 'not_found', 'This profile isn’t available.')
      const profile = await dependencies.profileQueriesFor(user).getAwsPublicProfileBySlug(slug)
      if (!profile) return mobileError(404, 'not_found', 'This profile isn’t available.')
      const viewingSomeoneElse = profile.id !== user.id
      // As the website's /people/[slug] page: no relationship on one's own profile; counts are null if they fail.
      const [relationship, summary] = await Promise.all([
        viewingSomeoneElse ? dependencies.relationshipFor(user, profile.id) : null,
        dependencies.networkSummary(user.id, profile.id).catch(() => null),
      ])
      return mobileJson({
        profile: toMobileProfile(profile, user.id),
        relationship: relationship ? toMobileProfileRelationship(relationship) : null,
        network: summary ? toMobileProfileNetwork(summary) : null,
      })
    },
  }
}
