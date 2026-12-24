import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLiveSessions } from '@/features/mobile-api/production-live-sessions'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): Join, while it is open: records the join and gives the meeting link (features/mobile-api/live-sessions.ts). */
export const POST = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { id } = await params
  return mobileLiveSessions.join(user, id)
})
