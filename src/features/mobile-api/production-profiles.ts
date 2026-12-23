import { getRelationshipStateFor } from '@/features/network/queries'
import { profileQueriesFor } from '@/features/profiles/aws-queries'
import { getProfileNetworkSummary } from '@/features/profiles/profile-network-stats'
import { getProfilePortfolioById } from '@/features/profiles/profile-portfolio-queries'
import { createMobileProfiles } from './profiles'

/**
 * GET /api/mobile/v1/profiles/:slug, with the public profile's Experience and Licences & Credentials sections,
 * and (batch 3) the viewer's connection state and the profile's counts, each for the member behind the token.
 */
export const mobileProfiles = createMobileProfiles({
  profileQueriesFor,
  portfolioFor: getProfilePortfolioById,
  relationshipFor: (user, targetId) => getRelationshipStateFor(user, targetId),
  networkSummary: (viewerId, profileId) => getProfileNetworkSummary(viewerId, profileId),
})
