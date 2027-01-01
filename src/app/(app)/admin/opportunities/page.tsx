import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { AdminChip, AdminEmptyState, AdminFilterBar, AdminPageHeader, AdminPagination, AdminPanel, formatAdminDate, readAdminPage } from '@/features/admin/components/admin-ui'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { pluralize } from '@/lib/format'
import { ListingStatusChip } from '@/features/opportunities/components/listing-status-chip'
import { OPPORTUNITY_TYPE_LABELS } from '@/features/opportunities/options'
import { ADMIN_OPPORTUNITIES_PATH } from '@/features/opportunities/paths'
import { reviewRepository, type ReviewFilter } from '@/features/opportunities/review-repository'
import { opportunitiesOpenFor } from '@/features/opportunities/switch'
import { REVIEW_COPY } from '@/features/opportunities/wording'

export const metadata: Metadata = { title: 'Opportunities · Admin' }
export const dynamic = 'force-dynamic'

const PAGE_SIZE = 50
const FILTERS: Array<{ value: ReviewFilter; label: string }> = [
  { value: 'waiting', label: 'Waiting' },
  { value: 'reported', label: 'Reported' },
  { value: 'live', label: 'Live' },
  { value: 'all', label: 'All' },
]

const EMPTY: Record<ReviewFilter, string> = {
  waiting: 'No listing is waiting for review.', reported: 'No listing has an open report.', live: 'No listing is live.', all: 'No listing has been sent for review yet.',
}

export default async function AdminOpportunitiesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user } = await requireAdminAccess('platform')
  if (!await opportunitiesOpenFor(user.id)) notFound()
  const params = await searchParams
  const filter = FILTERS.find((entry) => entry.value === params.show)?.value ?? 'waiting'
  const page = readAdminPage(params.page)
  const result = await Promise.all([
    reviewRepository.counts(user.id),
    reviewRepository.list(user.id, filter, { limit: PAGE_SIZE + 1, offset: (page - 1) * PAGE_SIZE }),
  ]).catch(() => null)
  const rows = result?.[1].slice(0, PAGE_SIZE) ?? []

  return (
    <div className="w-full max-w-page-wide space-y-5">
      <AdminPageHeader title={REVIEW_COPY.title} meta={result ? `${result[0].waiting} waiting` : undefined} description={REVIEW_COPY.intro} />
      <AdminFilterBar
        label="Filter listings"
        options={FILTERS.map(({ value, label }) => ({ href: `${ADMIN_OPPORTUNITIES_PATH}?show=${value}`, label, active: value === filter, count: result?.[0][value] ?? null }))}
      />
      <AdminPanel>
        {!result ? <AdminEmptyState title="Listings could not be loaded." description="Refresh the page in a minute." /> : rows.length ? (
          <ul className="divide-y divide-mist-100">
            {rows.map((row) => (
              <li key={row.opportunityId}>
                <Link href={`${ADMIN_OPPORTUNITIES_PATH}/${row.opportunityId}`} className="block px-4 py-3 transition hover:bg-mist-50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ocean-500 sm:px-5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 break-words font-semibold text-navy-950">{row.title}</span>
                    {row.isEdit ? <AdminChip>Changes to a live listing</AdminChip> : <ListingStatusChip status={row.status} />}
                    {row.featured ? <AdminChip>Featured</AdminChip> : null}
                    {row.warnings ? <AdminChip tone="danger">Shares warning</AdminChip> : null}
                    {row.openReports ? <AdminChip tone="danger">{pluralize(row.openReports, 'report')}</AdminChip> : null}
                    <span className="text-xs text-muted sm:ml-auto">Sent {formatAdminDate(row.submittedAt, true)}</span>
                  </span>
                  <span className="mt-1 block break-words text-sm text-muted">
                    {row.companyName} · {OPPORTUNITY_TYPE_LABELS[row.opportunityType]}{row.expiresAt ? ` · Runs until ${formatAdminDate(row.expiresAt)}` : ''}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : <AdminEmptyState title={EMPTY[filter]} />}
      </AdminPanel>
      <AdminPagination label="Listing pages" page={page} hasNext={(result?.[1].length ?? 0) > PAGE_SIZE} hrefFor={(target) => `${ADMIN_OPPORTUNITIES_PATH}?show=${filter}&page=${target}`} />
    </div>
  )
}
