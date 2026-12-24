import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileDgProfile } from '@/features/mobile-api/production-dg-profile'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): a one-minute link to the member's own DG profile PDF (features/mobile-api/dg-profile.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileDgProfile.download(user))
