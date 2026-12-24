import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileOrganizationPages } from '@/features/mobile-api/production-organization-pages'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): an organisation's page, its free recorded courses (the website's Courses tab) (organization-pages.ts). */
export const GET = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user }, { params }) => (
  mobileOrganizationPages.courses(user, (await params).slug)
))
