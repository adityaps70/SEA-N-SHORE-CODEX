import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileExtraRoutes } from '@/features/mobile-api/production-extra-routes'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): another member's connections, followers or following, as /people/:slug/network shows them. */
export const GET = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { slug } = await params
  return mobileExtraRoutes.networkList(user, slug, new URL(request.url))
})
