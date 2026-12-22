import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileReactions } from '@/features/mobile-api/production-reactions'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): who reacted to a comment, 30 a page (features/mobile-api/reactions.ts). */
export const GET = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { id } = await params
  return mobileReactions.comment(user, id, request)
})
