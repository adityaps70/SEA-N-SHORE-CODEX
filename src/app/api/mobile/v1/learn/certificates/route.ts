import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileCertificates } from '@/features/mobile-api/production-certificates'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 8): the member's own certificates (features/mobile-api/certificates.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileCertificates.list(user))
