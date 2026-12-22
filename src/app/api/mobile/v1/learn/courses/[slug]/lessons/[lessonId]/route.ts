import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLearn } from '@/features/mobile-api/production-learn'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): one open lesson, as the app shows it. */
export const GET = withMobileAuth<{ params: Promise<{ slug: string; lessonId: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { slug, lessonId } = await params
  return mobileLearn.lesson(user, slug, lessonId)
})
