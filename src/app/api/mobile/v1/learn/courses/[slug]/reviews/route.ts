import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLearn } from '@/features/mobile-api/production-learn'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, parity F2): a free course's approved reviews and the member's own rating state. */
export const GET = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user }, { params }) => (
  mobileLearn.reviews(user, (await params).slug)
))
