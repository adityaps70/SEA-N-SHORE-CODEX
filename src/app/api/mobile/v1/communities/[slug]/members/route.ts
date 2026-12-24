import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileExtraRoutes } from '@/features/mobile-api/production-extra-routes'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): a community's Members tab, with the website's visibility rules (features/mobile-api/extra-routes.ts). */
export const GET = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { slug } = await params
  return mobileExtraRoutes.communityMembers(user, slug, new URL(request.url))
})
