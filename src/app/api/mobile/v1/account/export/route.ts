import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileDataExport } from '@/features/mobile-api/production-data-export'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1, batch 7): download my data, behind a recent sign-in (features/mobile-api/data-export.ts). */
export const GET = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobileDataExport.download(user, request), { recentSignIn: true })
