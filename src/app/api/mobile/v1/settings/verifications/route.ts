import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileVerifications } from '@/features/mobile-api/production-verifications'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 7): where the member's verifications stand, read-only (features/mobile-api/verifications.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileVerifications.list(user))
