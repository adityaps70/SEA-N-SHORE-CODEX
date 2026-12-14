import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileReports } from '@/features/mobile-api/production-reports'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the report reasons for each kind of content, with their labels. */
export const GET = withMobileAuth(verifyMobileRequest, async () => mobileReports.reasons())
