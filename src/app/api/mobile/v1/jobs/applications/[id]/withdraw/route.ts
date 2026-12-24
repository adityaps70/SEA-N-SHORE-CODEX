import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMyJobs } from '@/features/mobile-api/production-my-jobs'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): withdraw this member's own application while it is still open (features/mobile-api/my-jobs.ts). */
export const POST = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user }, { params }) => (
  mobileMyJobs.withdraw(user, (await params).id)
))
