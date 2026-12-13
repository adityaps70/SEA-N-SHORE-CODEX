import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileProfiles } from '@/features/mobile-api/production-feed'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): a member's profile, as the website shows it to this viewer (features/mobile-api/profiles.ts). */
export const GET = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { slug } = await params
  return mobileProfiles.bySlug(user, slug)
})
