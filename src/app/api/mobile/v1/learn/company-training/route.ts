import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileCompanyTraining } from '@/features/mobile-api/production-company-training'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): the member's crew training invitations and the companies they share with (features/mobile-api/company-training.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileCompanyTraining.overview(user))
