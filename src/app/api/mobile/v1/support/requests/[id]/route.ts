import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileSupport } from '@/features/mobile-api/production-support'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 7): one of the member's support requests with its messages (features/mobile-api/support.ts). */
export const GET = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { id } = await params
  return mobileSupport.request(user, id)
})
