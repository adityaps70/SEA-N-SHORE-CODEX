import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileExtraRoutes } from '@/features/mobile-api/production-extra-routes'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ profileId: string }> }

/** Mobile app (API v1): the X on a "People you may know" card (hidden for 180 days), and its Undo. */
export const POST = withMobileAuth<Context>(verifyMobileRequest, async ({ user }, { params }) => {
  const { profileId } = await params
  return mobileExtraRoutes.dismissSuggestion(user, profileId)
})

export const DELETE = withMobileAuth<Context>(verifyMobileRequest, async ({ user }, { params }) => {
  const { profileId } = await params
  return mobileExtraRoutes.undoDismissSuggestion(user, profileId)
})
