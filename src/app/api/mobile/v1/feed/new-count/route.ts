import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePollNewPosts } from '@/features/mobile-api/production-poll-new-posts'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the feed's "N new posts" count since a time (features/mobile-api/poll-new-posts.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobilePollNewPosts.newCount(user, request))
