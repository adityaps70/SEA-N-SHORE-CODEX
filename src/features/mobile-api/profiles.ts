import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { createAwsProfileQueries } from '@/features/profiles/aws-queries'
import type { PublicProfile } from '@/features/profiles/types'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1): GET /api/mobile/v1/profiles/:slug, a member's profile read with the website's own code
 * (features/profiles), so it is missing exactly when the website's is: suspended, deleting or not yet onboarded
 * accounts, and either member having blocked the other. The website's public profile carries no contact details;
 * only the fields listed here leave the server.
 */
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

export function createMobileProfiles(dependencies: {
  profileQueriesFor: (user: AwsVerifiedUser) => Pick<ReturnType<typeof createAwsProfileQueries>, 'getAwsPublicProfileBySlug'>
}) {
  return {
    async bySlug(user: AwsVerifiedUser, slug: string) {
      // Passed as the website's /people/[slug] page passes it; only absurd lengths are refused before the database.
      if (!slug || slug.length > 100) return mobileError(404, 'not_found', 'This profile isn’t available.')
      const profile = await dependencies.profileQueriesFor(user).getAwsPublicProfileBySlug(slug)
      if (!profile) return mobileError(404, 'not_found', 'This profile isn’t available.')
      return mobileJson({ profile: toMobileProfile(profile, user.id) })
    },
  }
}
