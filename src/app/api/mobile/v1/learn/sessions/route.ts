import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLiveSessions } from '@/features/mobile-api/production-live-sessions'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): the member's next live sessions across their batches (features/mobile-api/live-sessions.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileLiveSessions.upcoming(user))
