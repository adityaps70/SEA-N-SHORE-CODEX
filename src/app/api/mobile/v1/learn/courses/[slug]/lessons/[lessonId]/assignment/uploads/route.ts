import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLearnWork } from '@/features/mobile-api/production-learn-work'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): a signed upload for one file of an assignment submission (features/mobile-api/learn-work.ts). */
export const POST = withMobileAuth<{ params: Promise<{ slug: string; lessonId: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { slug, lessonId } = await params
  return mobileLearnWork.upload(user, slug, lessonId, request)
})
