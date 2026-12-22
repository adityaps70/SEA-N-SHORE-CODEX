import { mobileCreatePost } from '@/features/mobile-api/production-create-post'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1): publish a post (text, photos or a poll) as the signed-in member
 * (features/mobile-api/create-post.ts). The edge firewall's exact text path for posts (infra/aws/app/edge.tf).
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileCreatePost.create(user, request))
