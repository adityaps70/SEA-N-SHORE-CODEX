import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileOrganizationPages } from '@/features/mobile-api/production-organization-pages'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): ask to join the organisation with a role, { role? } (organization-pages.ts). */
export const POST = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => (
  mobileOrganizationPages.requestAccess(user, (await params).slug, request)
))
