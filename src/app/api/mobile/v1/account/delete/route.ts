import { mobileAccountDeletion } from '@/features/mobile-api/production-account-deletion'
import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): delete the account from the app (features/mobile-api/account-deletion.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileAccountDeletion.status(user, request))

export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileAccountDeletion.remove(user, request))
