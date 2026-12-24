import { mobileMentions } from '@/features/mobile-api/production-mentions'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): who the member can tag with "@" (features/mobile-api/mentions.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileMentions.search(user, request))
