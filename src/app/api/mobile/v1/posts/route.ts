import { mobileCreatePost } from '@/features/mobile-api/production-create-post'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileShare } from '@/features/mobile-api/production-share'
import { mobileBodyAction } from '@/features/mobile-api/http'
import { MOBILE_REPOST_BODY_MAX_BYTES } from '@/features/mobile-api/share'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1): publish a post (text, photos or a poll) as the signed-in member
 * (features/mobile-api/create-post.ts), or repost one ({ action: 'repost', postId, body? },
 * features/mobile-api/share.ts). The edge firewall's exact text path for posts (infra/aws/app/edge.tf), every id in
 * the JSON body.
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => {
  if (await mobileBodyAction(request, MOBILE_REPOST_BODY_MAX_BYTES) === 'repost') return mobileShare.repost(user, request)
  return mobileCreatePost.create(user, request)
})
