import { mobileCommunities } from '@/features/mobile-api/production-communities'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the Communities page, Browse all and Your communities (features/mobile-api/communities.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileCommunities.list(user, request))
