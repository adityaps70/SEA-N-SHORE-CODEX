import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePostInteractions } from '@/features/mobile-api/production-post-interactions'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1): comment on a post, { postId, body, parentId? }, or edit your own comment, { action: 'edit',
 * commentId, body } (features/mobile-api/post-interactions.ts). The edge firewall's exact text path for comments
 * (infra/aws/app/edge.tf), every id in the JSON body.
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobilePostInteractions.comment(user, request))
