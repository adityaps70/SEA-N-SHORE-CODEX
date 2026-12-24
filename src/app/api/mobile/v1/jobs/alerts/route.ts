import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileMyJobs } from '@/features/mobile-api/production-my-jobs'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the website's Job alerts page (features/mobile-api/my-jobs.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobileMyJobs.alerts(user))

/**
 * Mobile app (API v1): create { action: 'create', name, queryString, frequency } or delete { action: 'delete', alertId }
 * an alert. One exact path with every id in the JSON body, so the alert's name and search text can join the edge
 * firewall's list of app text paths.
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileMyJobs.changeAlert(user, request))
