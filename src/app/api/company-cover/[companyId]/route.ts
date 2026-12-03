import { z } from 'zod'
import { getVerifiedUser } from '@/features/auth/queries'
import { query } from '@/lib/db/client'
import { getMediaObject } from '@/lib/aws/storage'
import { cdnImageRedirect } from '@/lib/media-cdn/cdn-redirect'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const companyIdSchema = z.string().uuid()
const MAX_COMPANY_COVER_BYTES = 5 * 1024 * 1024
const ALLOWED_CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

/** Organization cover image, streamed from private media storage to signed-in members. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ companyId: string }> },
): Promise<Response> {
  const viewer = await getVerifiedUser()
  if (!viewer) return new Response(null, { status: 401 })

  const { companyId } = await context.params
  const parsed = companyIdSchema.safeParse(companyId)
  if (!parsed.success) return new Response(null, { status: 404 })

  // Organization closure (0116): a closed organization's page (and so its cover) is not shown.
  const rows = await query<{ cover_path: string | null }>(
    'select cover_path from public.companies where id = $1 and closed_at is null limit 1',
    [parsed.data],
  )
  const storagePath = rows[0]?.cover_path?.trim()
  if (!storagePath) return new Response(null, { status: 404 })

  // Round P3 (B7): the cover's CDN size once the media CDN is configured.
  const redirect = cdnImageRedirect(storagePath, { width: 1600, cacheControl: 'private, max-age=3600' })
  if (redirect) return redirect

  try {
    const object = await getMediaObject({
      key: storagePath,
      maxBytes: MAX_COMPANY_COVER_BYTES,
    })
    const contentType = object.contentType?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
    if (!ALLOWED_CONTENT_TYPES.has(contentType)) return new Response(null, { status: 404 })

    return new Response(Uint8Array.from(object.body).buffer, {
      status: 200,
      headers: {
        'cache-control': 'private, max-age=3600',
        'content-length': String(object.contentLength),
        'content-type': contentType,
        'x-content-type-options': 'nosniff',
      },
    })
  } catch {
    return new Response(null, { status: 404 })
  }
}
