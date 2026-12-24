import { mobileCommunities } from '@/features/mobile-api/production-communities'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): join a community, or ask to join one that needs approval (features/mobile-api/communities.ts). */
export const POST = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { slug } = await params
  return mobileCommunities.join(user, slug)
})
