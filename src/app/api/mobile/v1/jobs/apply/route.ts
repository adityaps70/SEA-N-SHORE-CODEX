import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileJobApply } from '@/features/mobile-api/production-job-apply'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1): apply for a job with the Maritime Passport, { jobId, coverNote?, cv? }. The one path that
 * carries the member's message to the employer, with every id in the JSON body.
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileJobApply.apply(user, request))
