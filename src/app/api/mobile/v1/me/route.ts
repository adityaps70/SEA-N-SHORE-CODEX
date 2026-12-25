import { getAwsOwnProfileFor } from '@/features/profiles/aws-queries'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMe } from '@/features/mobile-api/production-me'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the signed-in member, their profile basics and (part B5) profile completion. */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => {
  const profile = await getAwsOwnProfileFor(user)
  return mobileMe.answer(user, profile)
})
