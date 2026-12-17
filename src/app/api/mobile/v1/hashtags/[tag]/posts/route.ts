import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileFeed } from '@/features/mobile-api/production-feed'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): posts with a hashtag, as the website's /hashtags/[tag] page shows them (features/mobile-api/feed.ts). */
export const GET = withMobileAuth<{ params: Promise<{ tag: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { tag } = await params
  return mobileFeed.hashtagPosts(user, tag, request)
})
