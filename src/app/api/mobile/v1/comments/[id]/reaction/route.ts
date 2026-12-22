import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePostInteractions } from '@/features/mobile-api/production-post-interactions'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): like a comment, change or remove the reaction (features/mobile-api/post-interactions.ts). */
export const POST = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { id } = await params
  return mobilePostInteractions.reactToComment(user, id, request)
})
