import { mobileEvents } from '@/features/mobile-api/production-events'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the events the member is attending, upcoming and past (features/mobile-api/events.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileEvents.mine(user))
