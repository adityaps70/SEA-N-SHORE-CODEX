import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePostInteractions } from '@/features/mobile-api/production-post-interactions'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): delete your own comment (features/mobile-api/post-interactions.ts). */
export const DELETE = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { id } = await params
  return mobilePostInteractions.deleteComment(user, id)
})
