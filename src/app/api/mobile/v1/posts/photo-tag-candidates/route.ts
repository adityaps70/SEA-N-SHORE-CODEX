import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobilePhotoTags } from '@/features/mobile-api/production-photo-tags'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): who the member can tag in a photo (features/mobile-api/photo-tags.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobilePhotoTags.candidates(user, request))
