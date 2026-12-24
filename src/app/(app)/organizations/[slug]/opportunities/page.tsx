import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Handshake, Plus } from 'lucide-react'
import { primaryButtonClass } from '@/components/ui/interactive-styles'
import { pluralize } from '@/lib/format'
import { ListingStatusChip } from '@/features/opportunities/components/listing-status-chip'
import { cardClass, shortDate } from '@/features/opportunities/components/styles'
import { listingRepository } from '@/features/opportunities/listing-repository'
import { loadOrganizationOpportunities, OrganizationOpportunitiesFrame } from '@/features/opportunities/organization-page'
import { managedListingHref, organizationOpportunitiesHref } from '@/features/opportunities/paths'
import { BUSINESS_COPY, LISTING_STATUS_LABELS } from '@/features/opportunities/wording'

export const metadata: Metadata = { title: BUSINESS_COPY.title, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

/** The organization's own listings with their state and numbers, for its owner and administrators. */
export default async function OrganizationOpportunitiesPage({ params }: { params: Promise<{ slug: string }> }) {
  const loaded = await loadOrganizationOpportunities((await params).slug)
  if (!loaded.manager) notFound()
  const { workspace, user, ready } = loaded
  const listings = ready ? await listingRepository.listForOrganization(user.id, workspace.id) : []

  return (
    <OrganizationOpportunitiesFrame loaded={loaded}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-navy-950 max-md:sr-only">{BUSINESS_COPY.title}</h1>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-muted max-md:mt-0">{BUSINESS_COPY.intro}</p>
        </div>
        {ready ? (
          <Link href={`${organizationOpportunitiesHref(workspace.slug)}/new`} className={`${primaryButtonClass} max-md:min-h-11 max-md:w-full`}>
            <Plus aria-hidden="true" className="size-4" /> New listing
          </Link>
        ) : null}
      </div>

      {!ready ? (
        <p role="status" className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950">{BUSINESS_COPY.notVerified}</p>
      ) : listings.length ? (
        <ul className="grid grid-cols-1 gap-3">
          {listings.map((listing) => (
            <li key={listing.id}>
              <Link href={managedListingHref(workspace.slug, listing.id)} className={`${cardClass} block transition hover:border-ocean-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ocean-500`}>
                <span className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 break-words font-semibold text-navy-950">{listing.title || 'Untitled draft'}</span>
                  <ListingStatusChip status={listing.status} />
                  {listing.editState ? <span className="text-xs font-semibold text-muted">Changes: {LISTING_STATUS_LABELS[listing.editState].toLowerCase()}</span> : null}
                  {listing.waiting ? <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-900">{pluralize(listing.waiting, 'request')} waiting</span> : null}
                </span>
                {listing.hiddenContact ? <span className="mt-1.5 block text-sm text-amber-900">{BUSINESS_COPY.hiddenContact}</span> : null}
                <span className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted">
                  <span><strong className="text-navy-950">{listing.views}</strong> {listing.views === 1 ? 'view' : 'views'}</span>
                  <span><strong className="text-navy-950">{listing.interested}</strong> interested</span>
                  <span><strong className="text-navy-950">{listing.accepted}</strong> accepted</span>
                  {listing.status === 'approved' || listing.status === 'paused' ? <span>Runs until {shortDate(listing.expiresAt)}</span> : null}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <section className={`${cardClass} py-10 text-center`}>
          <Handshake aria-hidden="true" className="mx-auto size-7 text-ocean-700" />
          <p className="mt-3 font-semibold text-navy-950">{BUSINESS_COPY.emptyTitle}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted">{BUSINESS_COPY.emptyText}</p>
        </section>
      )}
    </OrganizationOpportunitiesFrame>
  )
}
