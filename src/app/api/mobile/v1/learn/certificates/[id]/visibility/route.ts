import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileCertificates } from '@/features/mobile-api/production-certificates'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): show or hide one of the member's certificates on their profile (features/mobile-api/certificates.ts). */
export const POST = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { id } = await params
  return mobileCertificates.visibility(user, id, request)
})
