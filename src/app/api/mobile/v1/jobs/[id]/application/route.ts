import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileJobApply } from '@/features/mobile-api/production-job-apply'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): whether this member has applied or may apply, and what goes with an application. */
export const GET = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user }, { params }) => (
  mobileJobApply.state(user, (await params).id)
))
