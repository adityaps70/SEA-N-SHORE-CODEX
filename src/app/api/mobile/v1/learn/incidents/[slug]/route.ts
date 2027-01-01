import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileIncidents } from '@/features/mobile-api/production-incidents'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): one incident: video, the full article, key facts, what to learn and the member's quiz result. */
export const GET = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user }, { params }) => (
  mobileIncidents.incident(user, (await params).slug)
))
