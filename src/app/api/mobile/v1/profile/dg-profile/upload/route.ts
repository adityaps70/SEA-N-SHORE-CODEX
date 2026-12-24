import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileDgProfile } from '@/features/mobile-api/production-dg-profile'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): a signed upload for the member's DG profile PDF (features/mobile-api/dg-profile.ts). */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileDgProfile.prepareUpload(user, request))
