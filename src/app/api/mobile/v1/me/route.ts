import { getAwsOwnProfileFor } from '@/features/profiles/aws-queries'
import { mobileJson } from '@/features/mobile-api/http'
import { toMobileMe } from '@/features/mobile-api/me'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the signed-in member and their profile basics. */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => {
  const profile = await getAwsOwnProfileFor(user)
  return mobileJson(toMobileMe(user, profile))
})
