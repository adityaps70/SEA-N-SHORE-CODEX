import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileCertificates } from '@/features/mobile-api/production-certificates'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): one certificate as a PDF, by its enrolment id (features/mobile-api/certificates.ts). */
export const GET = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { id } = await params
  return mobileCertificates.pdf(user, id)
})
