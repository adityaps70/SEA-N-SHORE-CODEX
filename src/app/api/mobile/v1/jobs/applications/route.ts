import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMyJobs } from '@/features/mobile-api/production-my-jobs'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the website's My applications page, with each timeline (features/mobile-api/my-jobs.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileMyJobs.applications(user))
