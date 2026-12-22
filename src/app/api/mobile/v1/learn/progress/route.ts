import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLearn } from '@/features/mobile-api/production-learn'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): complete a lesson or save how far a video or audio lesson was played. */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileLearn.progress(user, request))
