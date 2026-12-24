import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileProfileEdit } from '@/features/mobile-api/production-profile-edit'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the website's suggestion lists, ?kind=vessel|certificate|rank (part B4, features/mobile-api/profile-edit.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileProfileEdit.taxonomy(user, request))
