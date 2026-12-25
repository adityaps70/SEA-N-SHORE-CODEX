import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePostExtras } from '@/features/mobile-api/production-post-extras'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): "Show less like this" on a post, { kind: 'show_less' } (features/mobile-api/post-extras.ts). */
export const POST = withMobileAuth<{ params: Promise<{ id: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { id } = await params
  return mobilePostExtras.feedback(user, id, request)
})
