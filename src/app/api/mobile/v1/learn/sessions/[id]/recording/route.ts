import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLiveSessions } from '@/features/mobile-api/production-live-sessions'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): a session's recording (features/mobile-api/live-sessions.ts). */
export const GET = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { id } = await params
  return mobileLiveSessions.recording(user, id)
})
