import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePostMenu } from '@/features/mobile-api/production-post-menu'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1): publish a post (text, photos or a poll) as the signed-in member (features/mobile-api/create-post.ts),
 * or edit one with { action: 'edit', postId, body } (features/mobile-api/post-menu.ts). The edge firewall's exact text
 * path for posts (infra/aws/app/edge.tf): every id in the JSON body.
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobilePostMenu.posts(user, request))
