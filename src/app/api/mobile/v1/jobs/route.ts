import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileJobs } from '@/features/mobile-api/production-jobs'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1): open jobs, newest first, page by page, with the member's Maritime Match badge and the website's
 * Rank / Vessel type filters; read-only (features/mobile-api/jobs.ts).
 */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileJobs.list(user, request))
