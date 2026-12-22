import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileOrganizations } from '@/features/mobile-api/production-search'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): an organisation's page and open jobs (features/mobile-api/organizations.ts). */
export const GET = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { slug } = await params
  return mobileOrganizations.organization(user, slug)
})
