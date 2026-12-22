import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePostMenu } from '@/features/mobile-api/production-post-menu'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): hide a post from the feed or show it again, { hidden } (features/mobile-api/post-menu.ts). */
export const POST = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { id } = await params
  return mobilePostMenu.hide(user, id, request)
})
