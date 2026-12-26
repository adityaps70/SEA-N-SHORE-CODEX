import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileIncidents } from '@/features/mobile-api/production-incidents'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): every published incident, newest first (features/mobile-api/incidents.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async () => mobileIncidents.list())
