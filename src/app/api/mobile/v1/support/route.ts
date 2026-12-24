import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileSupport } from '@/features/mobile-api/production-support'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1, batch 7): Help › Contact (features/mobile-api/support.ts). GET is the form; POST carries every
 * support message, a new request or a reply, with the request id in the body: one exact path for the edge firewall.
 */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileSupport.form(user))
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileSupport.action(user, request))
