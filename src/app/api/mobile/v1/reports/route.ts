import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileReports } from '@/features/mobile-api/production-reports'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): report content (features/mobile-api/reports.ts). */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileReports.report(user, request))
