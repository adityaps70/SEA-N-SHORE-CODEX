import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileDgProfile } from '@/features/mobile-api/production-dg-profile'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the member's own DG Shipping profile PDF (features/mobile-api/dg-profile.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileDgProfile.get(user))

/** Confirms an upload made with POST /profile/dg-profile/upload: the website checks the stored file before saving it. */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileDgProfile.confirmUpload(user, request))

export const DELETE = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileDgProfile.remove(user))
