import { mobileAuthFlows } from '@/features/mobile-api/production-auth-flows'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): new tokens from the refresh token (features/mobile-api/auth-flows.ts). */
export async function POST(request: Request) {
  return mobileAuthFlows.refresh(request)
}
