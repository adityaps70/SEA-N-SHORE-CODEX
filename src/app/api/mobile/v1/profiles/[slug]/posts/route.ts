import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileFeed } from '@/features/mobile-api/production-feed'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): a member's latest posts, as the website shows them to this viewer (features/mobile-api/feed.ts). */
export const GET = withMobileAuth<{ params: Promise<{ slug: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { slug } = await params
  return mobileFeed.authorPosts(user, slug)
})
