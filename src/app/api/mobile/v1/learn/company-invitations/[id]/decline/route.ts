import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileCompanyTraining } from '@/features/mobile-api/production-company-training'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): decline a crew training invitation (features/mobile-api/company-training.ts). */
export const POST = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { id } = await params
  return mobileCompanyTraining.decline(user, id)
})
