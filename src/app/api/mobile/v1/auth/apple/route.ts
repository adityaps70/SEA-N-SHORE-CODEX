import { appleSignIn } from '@/features/mobile-api/apple/production'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): Sign in with Apple from the app's native sheet (features/mobile-api/apple/flows.ts). */
export async function POST(request: Request) {
  return appleSignIn(request)
}
