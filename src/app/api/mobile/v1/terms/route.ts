import { termsAcceptanceRepository } from '@/features/legal/terms-acceptance'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'
import { createMobileTerms } from '@/features/mobile-api/terms'
import { siteOrigin } from '@/lib/site-url'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const terms = createMobileTerms({ repository: termsAcceptanceRepository, siteOrigin })

/** Mobile app (API v1): whether the signed-in member must accept the current Terms and Privacy Policy. */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => terms.status(user.id))

/** Mobile app (API v1): records that the member accepted the current version (source 'app'). */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => terms.accept(user.id, request))
