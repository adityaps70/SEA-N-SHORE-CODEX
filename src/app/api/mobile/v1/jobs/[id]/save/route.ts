import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMyJobs } from '@/features/mobile-api/production-my-jobs'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

/** Mobile app (API v1): whether this member saved the job (features/mobile-api/my-jobs.ts). */
export const GET = withMobileAuth<Params>(verifyMobileRequest, async ({ user }, { params }) => (
  mobileMyJobs.saveState(user, (await params).id)
))

/** Mobile app (API v1): save or unsave a job, { saved }. */
export const POST = withMobileAuth<Params>(verifyMobileRequest, async ({ user, request }, { params }) => (
  mobileMyJobs.save(user, (await params).id, request)
))
