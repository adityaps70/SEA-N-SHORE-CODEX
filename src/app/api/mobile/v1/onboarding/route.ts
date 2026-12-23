import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileOnboarding } from '@/features/mobile-api/production-onboarding'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1): what the onboarding screens need (features/mobile-api/onboarding.ts). Finishing onboarding is
 * POST /profile { action: 'onboard', … }, the app's exact text path for profile text.
 */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileOnboarding.setup(user))
