import { mobileAuthFlows } from '@/features/mobile-api/production-auth-flows'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): finishes Google sign-in with the app's code and PKCE verifier (features/mobile-api/auth-flows.ts). */
export async function POST(request: Request) {
  return mobileAuthFlows.google(request)
}
