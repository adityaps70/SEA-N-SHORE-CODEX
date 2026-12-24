import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileActivities } from '@/features/mobile-api/production-activities'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): My Activities, ?tab=posts|comments|hidden|deleted[&next=] (features/mobile-api/activities.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileActivities.list(user, request))
