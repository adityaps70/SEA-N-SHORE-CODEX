import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLearnWork } from '@/features/mobile-api/production-learn-work'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): an assignment, the learner's attempts and its file rules (features/mobile-api/learn-work.ts). */
export const GET = withMobileAuth<{ params: Promise<{ slug: string; lessonId: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { slug, lessonId } = await params
  return mobileLearnWork.assignment(user, slug, lessonId)
})
