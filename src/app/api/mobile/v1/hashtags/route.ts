import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileExtraRoutes } from '@/features/mobile-api/production-extra-routes'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the composer's "#" suggestions (features/mobile-api/extra-routes.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileExtraRoutes.hashtagSuggestions(user, new URL(request.url)))
