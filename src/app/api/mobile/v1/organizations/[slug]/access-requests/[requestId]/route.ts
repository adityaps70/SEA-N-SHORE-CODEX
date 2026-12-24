import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileOrganizationPages } from '@/features/mobile-api/production-organization-pages'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ slug: string; requestId: string }> }

/** Mobile app (API v1): withdraw the member's own waiting request to join (organization-pages.ts). */
export const DELETE = withMobileAuth<Params>(verifyMobileRequest, async ({ user }, { params }) => {
  const { slug, requestId } = await params
  return mobileOrganizationPages.withdrawRequest(user, slug, requestId)
})
