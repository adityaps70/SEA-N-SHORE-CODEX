import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileFeed } from '@/features/mobile-api/production-feed'
import { mobilePostMenu } from '@/features/mobile-api/production-post-menu'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): one post, as the website's post page shows it to this viewer (features/mobile-api/feed.ts). */
export const GET = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { id } = await params
  return mobileFeed.post(user, id)
})

/** Mobile app (API v1): delete a post (its author, or an admin of its organization; features/mobile-api/post-menu.ts). */
export const DELETE = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user }, { params }) => {
  const { id } = await params
  return mobilePostMenu.remove(user, id)
})
