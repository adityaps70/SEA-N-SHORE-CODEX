import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLearnWork } from '@/features/mobile-api/production-learn-work'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): a short-lived link to a file attached to an assignment (features/mobile-api/learn-work.ts). */
export const GET = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { id } = await params
  return mobileLearnWork.attachment(user, id)
})
