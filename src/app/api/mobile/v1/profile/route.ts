import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileProfileEdit } from '@/features/mobile-api/production-profile-edit'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the member's own profile as the edit screens show it. */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileProfileEdit.get(user))

/**
 * Mobile app (API v1): every change to the member's own profile, with every id in the JSON body. The one profile
 * path that carries the member's text (the edge firewall's exact-path exemption).
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileProfileEdit.change(user, request))
