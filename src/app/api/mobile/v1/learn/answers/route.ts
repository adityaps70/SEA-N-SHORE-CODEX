import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileLearnWork } from '@/features/mobile-api/production-learn-work'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Mobile app (API v1, batch 8): quiz answers and assignment submissions, the learner's own written text. One exact
 * path with every id in the JSON body, so the edge firewall can relax its script-in-body rule for it alone
 * (features/mobile-api/learn-work.ts).
 */
export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileLearnWork.answers(user, request))
