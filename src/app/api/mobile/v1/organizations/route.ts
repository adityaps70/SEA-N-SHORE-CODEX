import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileOrganizationPages } from '@/features/mobile-api/production-organization-pages'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the Organizations page, or with ?q= its search (features/mobile-api/organization-pages.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileOrganizationPages.hub(user, request))
