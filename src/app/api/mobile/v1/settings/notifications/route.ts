import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileEmailSettings } from '@/features/mobile-api/production-email-settings'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 7): Settings › Email notifications (features/mobile-api/email-settings.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileEmailSettings.get(user))
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileEmailSettings.update(user, request))
