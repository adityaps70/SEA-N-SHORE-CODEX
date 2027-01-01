import { mobileCourseDismissal } from '@/features/mobile-api/production-course-dismissal'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ courseId: string }> }

/** Mobile app (API v1): the X on a "Recommended for you" course (hidden for 180 days), and its Undo (features/mobile-api/course-dismissal.ts). */
export const POST = withMobileAuth<Context>(verifyMobileRequest, async ({ user }, { params }) => {
  const { courseId } = await params
  return mobileCourseDismissal.dismiss(user, courseId)
})

export const DELETE = withMobileAuth<Context>(verifyMobileRequest, async ({ user }, { params }) => {
  const { courseId } = await params
  return mobileCourseDismissal.undo(user, courseId)
})
