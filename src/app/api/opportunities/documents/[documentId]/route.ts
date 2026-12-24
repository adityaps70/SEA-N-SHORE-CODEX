import { z } from 'zod'
import { canUsePlatformAdminAuthority } from '@/features/admin/mfa-gate'
import { getVerifiedUser } from '@/features/auth/queries'
import { browseRepository } from '@/features/opportunities/browse-repository'
import { createDocumentLink } from '@/features/opportunities/documents'
import { memberCanBrowse, opportunitiesOpenFor } from '@/features/opportunities/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function answer(status: number, text: string) {
  return new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store' } })
}

/**
 * Opens a listing's PDF: checks access on every request, then sends the browser to a signed link that works for one
 * minute. One answer for every refusal, so it says nothing about which documents exist.
 */
export async function GET(_request: Request, context: { params: Promise<{ documentId: string }> }): Promise<Response> {
  const viewer = await getVerifiedUser()
  if (!viewer) return answer(401, 'Sign in to Sea N Shore to open this document.')
  const parsed = z.uuid().safeParse((await context.params).documentId)
  const unavailable = () => answer(404, 'This document is not available.')
  if (!parsed.success || !await opportunitiesOpenFor(viewer.id)) return unavailable()
  try {
    const [canBrowse, administrator] = await Promise.all([memberCanBrowse(viewer.id), canUsePlatformAdminAuthority(viewer.id)])
    const document = await browseRepository.documentForViewer(viewer.id, parsed.data, { canBrowse, administrator })
    if (!document) return unavailable()
    return new Response(null, { status: 302, headers: { location: await createDocumentLink(document), 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' } })
  } catch (error) {
    console.error('[opportunity_document_failed]', { code: (error as { code?: string } | null)?.code ?? null })
    return answer(503, 'This document could not be opened. Please try again.')
  }
}
