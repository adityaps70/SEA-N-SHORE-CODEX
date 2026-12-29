import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileCompanyTraining } from '@/features/mobile-api/production-company-training'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (private training): start or continue a staff-only course (features/mobile-api/company-training.ts). */
export const POST = withMobileAuth<{ params: Promise<{ courseId: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { courseId } = await params
  return mobileCompanyTraining.startStaffCourse(user, courseId)
})
