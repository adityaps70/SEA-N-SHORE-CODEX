import { mobileConfig } from '@/features/mobile-api/config'
import { siteOrigin } from '@/lib/site-url'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Mobile app (API v1): public start-up settings (minimum app version, legal links, support contact). */
export async function GET() {
  return Response.json(mobileConfig(siteOrigin()), {
    headers: { 'Cache-Control': 'public, max-age=300' },
  })
}
