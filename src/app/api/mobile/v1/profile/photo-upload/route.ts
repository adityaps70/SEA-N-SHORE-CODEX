import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileProfileEdit } from '@/features/mobile-api/production-profile-edit'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1): a short-lived link to upload a new profile photo to (then POST /profile { action: 'photo' }), or with
 * { kind: 'cover' } a cover photo (then POST /profile { action: 'cover' }).
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileProfileEdit.photoUpload(user, request))
