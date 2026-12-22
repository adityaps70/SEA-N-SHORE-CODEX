import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePostInteractions } from '@/features/mobile-api/production-post-interactions'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): a post's comments, a page of threads at a time (features/mobile-api/post-interactions.ts). */
export const GET = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { id } = await params
  return mobilePostInteractions.comments(user, id, request)
})

/**
 * Mobile app (API v1): comment on a post. Prefer POST /api/mobile/v1/comments { postId, body, parentId? }: only that
 * exact path is exempt from the edge firewall's cross-site-scripting body rule, which may refuse some comment text
 * here before it reaches the server.
 */
export const POST = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { id } = await params
  return mobilePostInteractions.commentOnPost(user, id, request)
})
