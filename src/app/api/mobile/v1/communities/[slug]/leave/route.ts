import { mobileCommunities } from '@/features/mobile-api/production-communities'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): leave a community, or withdraw a request to join (features/mobile-api/communities.ts). */
export const POST = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { slug } = await params
  return mobileCommunities.leave(user, slug)
})
