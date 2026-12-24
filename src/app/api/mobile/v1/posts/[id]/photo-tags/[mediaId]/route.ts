import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePhotoTags } from '@/features/mobile-api/production-photo-tags'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): remove a tag from a post's photo (features/mobile-api/photo-tags.ts). */
export const DELETE = withMobileAuth<{ params: Promise<{ id: string; mediaId: string }> }>(verifyMobileRequest, async ({ user, request }, { params }) => {
  const { id, mediaId } = await params
  return mobilePhotoTags.remove(user, id, mediaId, request)
})
