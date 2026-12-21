import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLearn } from '@/features/mobile-api/production-learn'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): free courses to browse, and the member's own (features/mobile-api/learn.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileLearn.list(user, request))
