import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileCompanyTraining } from '@/features/mobile-api/production-company-training'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): accept a crew training invitation (features/mobile-api/company-training.ts). */
export const POST = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ request, user }, { params }) => {
  const { id } = await params
  // Optional body { consentVersion }: the version of the sharing terms the member was shown (older builds send none).
  const body: unknown = await request.json().catch(() => null)
  return mobileCompanyTraining.accept(user, id, body)
})
