import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileNotifications } from '@/features/mobile-api/production-notifications'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): mark notifications read, { ids } or { all: true } (features/mobile-api/notifications.ts). */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileNotifications.markRead(user, request))
