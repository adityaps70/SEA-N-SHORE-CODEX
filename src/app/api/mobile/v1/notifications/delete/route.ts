import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileNotifications } from '@/features/mobile-api/production-notifications'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): delete notifications, { ids } (features/mobile-api/notifications.ts). */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileNotifications.remove(user, request))
