import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileBlocked } from '@/features/mobile-api/production-blocked'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): unmute one entry of Blocked & muted (features/mobile-api/blocked.ts). */
export const DELETE = withMobileAuth<{ params: Promise<{ muteId: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { muteId } = await params
  return mobileBlocked.unmute(user, muteId)
})
