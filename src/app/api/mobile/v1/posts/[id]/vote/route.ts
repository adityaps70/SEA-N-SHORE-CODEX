import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePollNewPosts } from '@/features/mobile-api/production-poll-new-posts'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): vote in a post's poll, { optionId } (features/mobile-api/poll-new-posts.ts). */
export const POST = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { id } = await params
  return mobilePollNewPosts.vote(user, id, request)
})
