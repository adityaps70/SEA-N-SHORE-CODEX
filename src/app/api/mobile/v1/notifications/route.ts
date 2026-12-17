import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileNotifications } from '@/features/mobile-api/production-notifications'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the member's latest notifications (features/mobile-api/notifications.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileNotifications.list(user))
