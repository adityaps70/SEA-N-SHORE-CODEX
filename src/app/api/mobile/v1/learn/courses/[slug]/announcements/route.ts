import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLearn } from '@/features/mobile-api/production-learn'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, parity F3): a free course's announcements, for enrolled members. */
export const GET = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user }, { params }) => (
  mobileLearn.announcements(user, (await params).slug)
))
