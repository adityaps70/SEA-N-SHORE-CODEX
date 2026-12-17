import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileFeed } from '@/features/mobile-api/production-feed'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): an organisation's posts, as its page's Posts tab shows them (features/mobile-api/feed.ts). */
export const GET = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { slug } = await params
  return mobileFeed.organizationPosts(user, slug, request)
})
