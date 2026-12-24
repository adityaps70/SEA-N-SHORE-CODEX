import { mobileCreatePost } from '@/features/mobile-api/production-create-post'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): removes an upload the member took out before posting (features/mobile-api/create-post.ts). */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileCreatePost.discardUpload(user, request))
