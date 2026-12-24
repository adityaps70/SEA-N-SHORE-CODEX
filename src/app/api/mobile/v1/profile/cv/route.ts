import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileProfileEdit } from '@/features/mobile-api/production-profile-edit'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the member's own CV as the website's Download CV makes it (part B5, a PDF). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileProfileEdit.cv(user))
