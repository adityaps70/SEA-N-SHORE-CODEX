import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLiveSessions } from '@/features/mobile-api/production-live-sessions'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): the sessions of the member's batch in one course, with their attendance (features/mobile-api/live-sessions.ts). */
export const GET = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { slug } = await params
  return mobileLiveSessions.course(user, slug)
})
