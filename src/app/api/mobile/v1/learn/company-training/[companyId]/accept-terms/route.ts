import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileCompanyTraining } from '@/features/mobile-api/production-company-training'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (private training): staff who accepted the first sharing terms accept v2 (features/mobile-api/company-training.ts). */
export const POST = withMobileAuth<{ params: Promise<{ companyId: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { companyId } = await params
  return mobileCompanyTraining.acceptTerms(user, companyId)
})
