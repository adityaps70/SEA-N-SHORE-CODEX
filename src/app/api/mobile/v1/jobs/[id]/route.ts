import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileJobs } from '@/features/mobile-api/production-jobs'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1): one open job with the member's Maritime Match and similar jobs; `?includeClosed=1` opens a closed
 * job the list labelled. Apply opens its page on the website (features/mobile-api/jobs.ts).
 */
export const GET = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { id } = await params
  return mobileJobs.byId(user, id, request)
})
