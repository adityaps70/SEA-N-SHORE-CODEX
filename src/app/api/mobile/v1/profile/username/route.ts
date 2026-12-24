import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileOnboarding } from '@/features/mobile-api/production-onboarding'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the website's live username check, ?u=<name> (features/mobile-api/onboarding.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileOnboarding.username(user, request))
