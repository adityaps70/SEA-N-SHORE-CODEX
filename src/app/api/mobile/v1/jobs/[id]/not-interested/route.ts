import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileJobs } from '@/features/mobile-api/production-jobs'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

/** Mobile app (API v1): "Not interested" on Jobs for you, { dismissed: true }, and its Undo, { dismissed: false } (features/mobile-api/jobs.ts). */
export const POST = withMobileAuth<Params>(verifyMobileRequest, async ({ user, request }, { params }) => (
  mobileJobs.notInterested(user, (await params).id, request)
))
