import { listVisibleFoundingBadges } from '@/features/billing/founding-badge-repository'
import { getPeopleSimilarToFor, getRelationshipStateFor } from '@/features/network/queries'
import { profileQueriesFor } from '@/features/profiles/aws-queries'
import { organizationLinkRepository } from '@/features/profiles/organization-link-repository'
import { getProfileNetworkSummary } from '@/features/profiles/profile-network-stats'
import { getProfilePortfolioById } from '@/features/profiles/profile-portfolio-queries'
import { siteOrigin } from '@/lib/site-url'
import { createMobileProfiles } from './profiles'

/**
 * GET /api/mobile/v1/profiles/:slug, with the public profile's Experience and Licences & Credentials sections,
 * (batch 3) the viewer's connection state and the profile's counts, and (part B5) its Organizations section and
 * "People similar to", each for the member behind the token.
 */
export const mobileProfiles = createMobileProfiles({
  profileQueriesFor,
  portfolioFor: getProfilePortfolioById,
  relationshipFor: (user, targetId) => getRelationshipStateFor(user, targetId),
  networkSummary: (viewerId, profileId) => getProfileNetworkSummary(viewerId, profileId),
  // The website's getProfileOrganizations (profiles/queries.ts) reads this repository by the profile's id.
  organizationsFor: (profileId) => organizationLinkRepository.listProfileOrganizations(profileId),
  similarPeopleFor: (user, profileId) => getPeopleSimilarToFor(user, profileId, 5),
  siteOrigin,
  foundingBadgesFor: (profileIds) => listVisibleFoundingBadges(profileIds),
})
