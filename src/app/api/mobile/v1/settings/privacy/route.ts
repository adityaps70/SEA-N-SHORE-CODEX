import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePrivacy } from '@/features/mobile-api/production-privacy'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): Settings › Privacy (features/mobile-api/privacy.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobilePrivacy.get(user))

/** One setting at a time, { key, value }, as the website saves them. */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobilePrivacy.change(user, request))
