import { mobileJson } from '@/features/mobile-api/http'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'
import { issueRealtimeTicket } from '@/features/realtime/issue-ticket'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1): the live-connection pass, as POST /api/realtime/ticket gives the website. The app opens
 * `${webSocketUrl}?ticket=${ticket}` within 60 seconds. The realtime authorizer checks the Origin header only when
 * one is sent: the app sends none, or the website's own address.
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileJson(issueRealtimeTicket(user.id)))
