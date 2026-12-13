import { mobileAccountFlows } from '@/features/mobile-api/production-account-flows'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): confirm the email address with its code (features/mobile-api/account-flows.ts). */
export async function POST(request: Request) {
  return mobileAccountFlows.confirmEmail(request)
}
