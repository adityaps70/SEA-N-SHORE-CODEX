import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileBodyAction } from '@/features/mobile-api/http'
import { mobileOnboarding } from '@/features/mobile-api/production-onboarding'
import { mobileProfileEdit } from '@/features/mobile-api/production-profile-edit'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the member's own profile as the edit screens show it. */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileProfileEdit.get(user))

/**
 * Mobile app (API v1): every change to the member's own profile, with every id in the JSON body. The one profile
 * path that carries the member's text (the edge firewall's exact-path exemption), finishing onboarding included
 * ({ action: 'onboard', … }).
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => {
  // Batch 2: finishing onboarding ({ action: 'onboard', … }, features/mobile-api/onboarding.ts) shares the profile text path.
  if (await mobileBodyAction(request) === 'onboard') return mobileOnboarding.complete(user, request)
  return mobileProfileEdit.change(user, request)
})
