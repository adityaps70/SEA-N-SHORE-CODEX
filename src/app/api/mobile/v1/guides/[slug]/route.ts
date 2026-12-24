import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileGuides } from '@/features/mobile-api/production-support'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 7): one published guide (features/mobile-api/guides.ts). */
export const GET = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { slug } = await params
  return mobileGuides.guide(user, slug)
})
