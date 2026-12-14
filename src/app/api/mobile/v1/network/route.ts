import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileNetwork } from '@/features/mobile-api/production-network'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): My network lists (features/mobile-api/network.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileNetwork.list(user, request))
