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
 * path that carries the member's text (the edge firewall's exact-path exemption), finishing onboarding
 * ({ action: 'onboard', … }) and changing the username ({ action: 'username', username }) included.
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => {
  // Batch 2: finishing onboarding ({ action: 'onboard', … }) and changing the username ({ action: 'username', … },
  // owner 22 Dec), both in features/mobile-api/onboarding.ts, share the profile text path.
  const action = await mobileBodyAction(request)
  if (action === 'onboard') return mobileOnboarding.complete(user, request)
  if (action === 'username') return mobileOnboarding.changeUsername(user, request)
  return mobileProfileEdit.change(user, request)
})
