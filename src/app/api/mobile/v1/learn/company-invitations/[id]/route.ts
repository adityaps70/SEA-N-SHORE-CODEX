import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileCompanyTraining } from '@/features/mobile-api/production-company-training'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): one crew training invitation and what accepting shares (features/mobile-api/company-training.ts). */
export const GET = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { id } = await params
  return mobileCompanyTraining.invitation(user, id)
})
