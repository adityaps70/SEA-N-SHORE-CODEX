import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileProfileEdit } from '@/features/mobile-api/production-profile-edit'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1): the website's suggestion lists, ?kind=vessel|certificate|rank (part B4), and (25 Dec) the role
 * pickers' lists, the organization types and the countries, ?kind=role|organization_type|country (features/mobile-api/profile-edit.ts).
 */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileProfileEdit.taxonomy(user, request))
