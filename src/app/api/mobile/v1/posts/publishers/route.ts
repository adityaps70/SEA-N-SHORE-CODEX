import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePostExtras } from '@/features/mobile-api/production-post-extras'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the organizations the member may post for, the website's "Post as" (features/mobile-api/post-extras.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobilePostExtras.publishers(user))
