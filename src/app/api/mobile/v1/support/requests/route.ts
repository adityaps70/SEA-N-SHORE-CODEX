import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileSupport } from '@/features/mobile-api/production-support'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 7): Help › My requests (features/mobile-api/support.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileSupport.list(user))
