import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { z } from 'zod'
import { MobilePageBar } from '@/components/navigation/mobile-page-bar'
import { backLinkClass } from '@/components/ui/interactive-styles'
import { signedAvatarUrls } from '@/features/opportunities/avatars'
import { InterestedMembers } from '@/features/opportunities/components/interested-members'
import { ListingControls, type ListingControl } from '@/features/opportunities/components/listing-controls'
import { ListingCertificateUpload, ListingDocuments } from '@/features/opportunities/components/listing-documents'
import { ListingFields } from '@/features/opportunities/components/listing-fields'
import { ListingForm } from '@/features/opportunities/components/listing-form'
import { ListingStatusChip } from '@/features/opportunities/components/listing-status-chip'
import { cardClass, shortDate } from '@/features/opportunities/components/styles'
import { interestRepository } from '@/features/opportunities/interest-repository'
import { saveListingAction } from '@/features/opportunities/listing-actions'
import { listingRepository } from '@/features/opportunities/listing-repository'
import { loadOrganizationOpportunities, OrganizationOpportunitiesFrame } from '@/features/opportunities/organization-page'
import { organizationOpportunitiesHref } from '@/features/opportunities/paths'
import type { ManagedListing } from '@/features/opportunities/types'
import { BUSINESS_COPY, LISTING_STATUS_LABELS } from '@/features/opportunities/wording'

export const metadata: Metadata = { title: 'Listing', robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

const Notice = ({ tone, title, children }: { tone: 'warning' | 'danger' | 'info'; title?: string; children: ReactNode }) => (
  <div role="status" className={`rounded-2xl border px-4 py-3 text-sm leading-6 ${tone === 'danger' ? 'border-red-200 bg-red-50 text-red-900' : tone === 'warning' ? 'border-amber-200 bg-amber-50 text-amber-950' : 'border-sky-200 bg-sky-50 text-sky-950'}`}>
    {title ? <p className="font-bold">{title}</p> : null}
    <p className="whitespace-pre-line break-words">{children}</p>
  </div>
)

function controlsFor(listing: ManagedListing): ListingControl[] {
  if (listing.status === 'closed' || listing.status === 'taken_down') return []
  const { working, live } = listing
  return [
    ...(working?.state === 'submitted' ? ['take_back' as const] : []),
    ...(live && !working ? ['edit' as const] : []),
    ...(listing.status === 'approved' ? ['pause' as const] : []),
    ...(listing.status === 'paused' ? ['resume' as const] : []),
    ...(live && working && working.state !== 'submitted' ? ['discard_edit' as const] : []),
    ...(!live && working?.state !== 'submitted' ? ['delete_draft' as const] : []),
    ...(live ? ['close' as const] : []),
  ]
}

/** One listing for the organization: its state, the form while it can be edited, and the interested members. */
export default async function ManagedOpportunityPage({ params }: { params: Promise<{ slug: string; opportunityId: string }> }) {
  const { slug, opportunityId } = await params
  if (!z.uuid().safeParse(opportunityId).success) notFound()
  const loaded = await loadOrganizationOpportunities(slug)
  const { user, workspace, ready } = loaded

  // The contact person of this listing who does not manage the organization: its interested members, nothing else.
  if (!ready) {
    const listing = await listingRepository.getForContact(user.id, workspace.id, opportunityId)
    if (!listing) notFound()
    const members = await interestRepository.listForListing(user.id, workspace.id, opportunityId)
    return (
      <div className="mx-auto w-full max-w-page-narrow space-y-4">
        <MobilePageBar backHref={`/organizations/${workspace.slug}`} title={BUSINESS_COPY.requestsTitle} />
        <header>
          <p className="text-sm font-semibold text-muted">{workspace.name}</p>
          <h1 className="break-words text-2xl font-bold tracking-tight text-navy-950">{listing.title}</h1>
        </header>
        <InterestedMembers listing={listing.title} members={members} avatarUrls={await signedAvatarUrls(members.map((member) => ({ key: member.id, avatarPath: member.avatarPath })))} />
      </div>
    )
  }

  const listing = await listingRepository.getForManager(user.id, workspace.id, opportunityId)
  if (!listing) notFound()
  const members = listing.publishedAt ? await interestRepository.listForListing(user.id, workspace.id, opportunityId) : []
  const open = listing.status !== 'closed' && listing.status !== 'taken_down'
  const editing = open && listing.working && listing.working.state !== 'submitted' ? listing.working : null
  const shown = editing ? null : listing.working ?? listing.live ?? listing.rejected
  const title = (listing.live ?? listing.working ?? listing.rejected)?.content.title || 'Untitled draft'
  // A refused edit of an approved listing: the approved version is still live, so say why the edit was refused.
  const refusal = listing.working?.state === 'changes_requested' ? listing.working : listing.rejected

  return (
    <OrganizationOpportunitiesFrame loaded={loaded}>
      <Link href={organizationOpportunitiesHref(workspace.slug)} className={backLinkClass}><ArrowLeft aria-hidden="true" className="size-4" /> All listings</Link>
      <header className={cardClass}>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="min-w-0 break-words text-xl font-bold tracking-tight text-navy-950">{title}</h1>
          <ListingStatusChip status={listing.status} />
          {listing.featured ? <span className="rounded-full bg-ocean-50 px-2.5 py-0.5 text-xs font-bold text-ocean-800">Featured</span> : null}
        </div>
        {listing.live && open ? (
          <p className="mt-1 text-sm text-muted">
            {listing.status === 'expired' ? 'Ended on' : 'Runs until'} {shortDate(listing.expiresAt)}.
            {listing.status === 'expired' ? ' To list it again, make your changes and send it for review.' : ''}
          </p>
        ) : null}
        {controlsFor(listing).length ? <div className="mt-3"><ListingControls opportunityId={listing.id} organizationSlug={workspace.slug} controls={controlsFor(listing)} /></div> : null}
      </header>

      {listing.takenDownReason ? <Notice tone="danger" title={LISTING_STATUS_LABELS.taken_down}>{listing.takenDownReason}</Notice> : null}
      {listing.hiddenContact && open ? <Notice tone="warning">{BUSINESS_COPY.hiddenContact}</Notice> : null}
      {refusal?.reviewReason && open ? <Notice tone={refusal.state === 'rejected' ? 'danger' : 'warning'} title={LISTING_STATUS_LABELS[refusal.state === 'rejected' ? 'rejected' : 'changes_requested']}>{refusal.reviewReason}</Notice> : null}
      {listing.live && listing.working && open ? <Notice tone="info">{BUSINESS_COPY.editNote}</Notice> : null}

      {listing.publishedAt ? <InterestedMembers listing={title} members={members} avatarUrls={await signedAvatarUrls(members.map((member) => ({ key: member.id, avatarPath: member.avatarPath })))} /> : null}

      {editing ? (
        <ListingForm
          key={editing.id}
          action={saveListingAction.bind(null, listing.id)}
          content={editing.content}
          everyRegistration={await listingRepository.acceptsEveryRegistration()}
          contacts={await listingRepository.listContactOptions(user.id, workspace.id)}
          certificate={<ListingCertificateUpload opportunityId={listing.id} certificate={editing.certificate} />}
          hasCertificate={editing.certificate !== null}
          documents={<ListingDocuments opportunityId={listing.id} documents={editing.documents} />}
          isDraft
        />
      ) : shown ? (
        <section aria-labelledby="listing-heading" className={cardClass}>
          <h2 id="listing-heading" className="text-base font-bold text-navy-950">{shown.content.title}</h2>
          <p className="mb-4 mt-1 text-[15px] leading-6 text-ink">{shown.content.summary}</p>
          <ListingFields
            content={shown.content}
            contact={<p>{shown.contactName ?? 'No longer a member'}</p>}
            registration={{ given: shown.content, certificate: shown.certificate }}
            documents={shown.documents}
          />
        </section>
      ) : null}
    </OrganizationOpportunitiesFrame>
  )
}
