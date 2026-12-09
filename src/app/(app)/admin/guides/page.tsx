import type { Metadata } from 'next'
import Link from 'next/link'
import { AdminChip, AdminEmptyState, AdminPageHeader, AdminPanel } from '@/features/admin/components/admin-ui'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { formatGuideDate } from '@/features/guides/guide-policy'
import { GuidesUnavailableError, guidesRepository } from '@/features/guides/repository'
import type { GuideSummary } from '@/features/guides/types'
import { supportPrimaryButtonClass } from '@/features/support/components/form-styles'

export const metadata: Metadata = { title: 'Guides · Admin' }
export const dynamic = 'force-dynamic'

/** SEO round 1 (8): Admin › Guides. Articles for seafarers, public at /guides once published. */
export default async function AdminGuidesPage({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  await requireAdminAccess('platform')
  const { deleted } = await searchParams
  let guides: GuideSummary[] | null
  try {
    guides = await guidesRepository.listAll()
  } catch (error) {
    if (!(error instanceof GuidesUnavailableError)) throw error
    guides = null
  }

  return (
    <div className="w-full max-w-4xl space-y-5">
      <AdminPageHeader
        title="Guides"
        meta={guides ? `${guides.length} ${guides.length === 1 ? 'guide' : 'guides'}` : undefined}
        description="Articles for seafarers and maritime employers. Published guides appear at /guides, in Google’s sitemap, and link to open jobs and courses."
        actions={guides ? <Link href="/admin/guides/new" className={supportPrimaryButtonClass}>New guide</Link> : null}
      />
      {deleted ? <p role="status" className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900">The guide was deleted.</p> : null}
      {!guides ? (
        <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Guides are not switched on yet: the database update (migration 0120) is still to be applied.
        </p>
      ) : guides.length === 0 ? (
        <AdminPanel><AdminEmptyState title="No guides yet" description="Write the first one: a step-by-step answer to a question seafarers often ask." /></AdminPanel>
      ) : (
        <AdminPanel>
          <ul className="divide-y divide-mist-100">
            {guides.map((guide) => (
              <li key={guide.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <Link href={`/admin/guides/${guide.id}`} className="font-semibold text-navy-950 hover:underline">{guide.title}</Link>
                  <p className="truncate text-sm text-muted">/guides/{guide.slug}</p>
                </div>
                <div className="flex items-center gap-2 text-sm text-muted">
                  <span>Updated {formatGuideDate(guide.updatedAt)}</span>
                  <AdminChip tone={guide.status === 'published' ? 'success' : 'neutral'}>{guide.status === 'published' ? 'Published' : 'Draft'}</AdminChip>
                </div>
              </li>
            ))}
          </ul>
        </AdminPanel>
      )}
    </div>
  )
}
