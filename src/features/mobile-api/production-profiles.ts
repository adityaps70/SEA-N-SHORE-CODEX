import { profileQueriesFor } from '@/features/profiles/aws-queries'
import { getProfilePortfolioById } from '@/features/profiles/profile-portfolio-queries'
import { createMobileProfiles } from './profiles'

/** GET /api/mobile/v1/profiles/:slug, with the public profile's Experience and Licences & Credentials sections. */
export const mobileProfiles = createMobileProfiles({ profileQueriesFor, portfolioFor: getProfilePortfolioById })
