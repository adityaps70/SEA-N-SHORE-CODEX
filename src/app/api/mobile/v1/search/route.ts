import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileSearch } from '@/features/mobile-api/production-search'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): search people, jobs and organisations (features/mobile-api/search.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileSearch.search(user, request))
