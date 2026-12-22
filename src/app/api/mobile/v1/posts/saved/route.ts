import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePostMenu } from '@/features/mobile-api/production-post-menu'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the website's Saved posts page, the latest 50 (features/mobile-api/post-menu.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobilePostMenu.saved(user))
