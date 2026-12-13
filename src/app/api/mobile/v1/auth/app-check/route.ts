import { mobileAccountFlows } from '@/features/mobile-api/production-account-flows'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): the one-time challenge for app sign-up's App Attest / Play Integrity proof (features/mobile-api/account-flows.ts). */
export async function POST() {
  return mobileAccountFlows.appCheck()
}
