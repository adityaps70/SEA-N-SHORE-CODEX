import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileJobApply } from '@/features/mobile-api/production-job-apply'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): a short-lived link to upload a PDF CV for an application to this job. */
export const POST = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => (
  mobileJobApply.cvUpload(user, (await params).id, request)
))
