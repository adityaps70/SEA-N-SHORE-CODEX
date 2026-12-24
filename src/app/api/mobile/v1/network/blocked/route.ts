import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileBlocked } from '@/features/mobile-api/production-blocked'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the members this member blocked and what they muted (features/mobile-api/blocked.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileBlocked.list(user))
