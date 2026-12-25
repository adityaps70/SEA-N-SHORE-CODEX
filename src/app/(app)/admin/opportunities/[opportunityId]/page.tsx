import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'
import { ArrowLeft, TriangleAlert } from 'lucide-react'
import { z } from 'zod'
import { backLinkClass, textLinkClass } from '@/components/ui/interactive-styles'
import { AdminChip, AdminPageHeader, AdminPanel, formatAdminDate } from '@/features/admin/components/admin-ui'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { accessRoleLabel } from '@/features/organizations/access-request-labels'
import { ListingFields } from '@/features/opportunities/components/listing-fields'
import { ListingStatusChip } from '@/features/opportunities/components/listing-status-chip'
import { ReviewDecisionForm, ReviewQuickButton, TakeDownForm } from '@/features/opportunities/components/review-forms'
import { ADMIN_OPPORTUNITIES_PATH } from '@/features/opportunities/paths'
import { reviewRepository } from '@/features/opportunities/review-repository'
import { opportunitiesOpenFor } from '@/features/opportunities/switch'
import { FIELD_LABELS, LISTING_STATUS_LABELS, NOT_AN_OFFER_CONFIRMATION, REPORT_COPY, REVIEW_COPY } from '@/features/opportunities/wording'

export const metadata: Metadata = { title: 'Listing review · Admin' }
export const dynamic = 'force-dynamic'

const Panel = ({ title, children }: { title: string; children: ReactNode }) => (
  <AdminPanel className="p-4 sm:p-5">
    <h2 className="mb-3 text-base font-bold text-navy-950">{title}</h2>
    {children}
  </AdminPanel>
)

/** The full listing for the reviewer, with its registration numbers, documents, warnings and the decision. */
export default async function AdminOpportunityPage({ params }: { params: Promise<{ opportunityId: string }> }) {
  const { user } = await requireAdminAccess('platform')
  if (!await opportunitiesOpenFor(user.id)) notFound()
  const { opportunityId } = await params
  if (!z.uuid().safeParse(opportunityId).success) notFound()
  const review = await reviewRepository.get(user.id, opportunityId)
  if (!review) notFound()
  const { listing, company, contact, reports } = review
  const waiting = listing.working?.state === 'submitted' ? listing.working : null
  // A draft the business is still writing is its own; the reviewer reads what was sent.
  const shown = waiting ?? listing.live ?? listing.rejected ?? (listing.working?.state === 'changes_requested' ? listing.working : null)
  if (!shown) notFound()
  const { content } = shown
  const closed = listing.status === 'closed' || listing.status === 'taken_down'

  return (
    <div className="w-full max-w-page-wide space-y-5">
      <Link href={ADMIN_OPPORTUNITIES_PATH} className={backLinkClass}><ArrowLeft aria-hidden="true" className="size-4" /> All listings</Link>
      <AdminPageHeader title={content.title} meta={<ListingStatusChip status={listing.status} />} description={content.summary} />

      {shown.warnings.length ? (
        <div role="alert" className="flex gap-3 rounded-xl border-2 border-red-300 bg-red-50 p-4 text-red-900">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          <div>
            <p className="font-bold">{REVIEW_COPY.warningTitle}</p>
            <p className="mt-1 text-sm">{REVIEW_COPY.warningText} <strong>{shown.warnings.join(', ')}</strong></p>
          </div>
        </div>
      ) : null}
      {listing.takenDownReason ? <p role="status" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"><strong>{LISTING_STATUS_LABELS.taken_down}:</strong> {listing.takenDownReason}</p> : null}
      {!waiting && shown.reviewReason ? <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"><strong>Reason given:</strong> {shown.reviewReason}</p> : null}

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-5">
          <Panel title={waiting && listing.live ? 'Changes waiting for review' : 'Listing'}>
            <ListingFields
              content={content}
              contact={<p>{shown.contactName ?? 'No longer a member'}</p>}
              registration={{ cin: content.cin, gstin: content.gstin, certificate: shown.certificate, openCertificate: true }}
              documents={shown.documents}
            />
            <p className="mt-4 border-t border-mist-100 pt-4 text-sm text-ink">
              {FIELD_LABELS.notAnOfferConfirmed}: “{NOT_AN_OFFER_CONFIRMATION}” <strong>{content.notAnOfferConfirmed ? 'Ticked' : 'Not ticked'}</strong>
            </p>
          </Panel>
          {waiting && listing.live ? (
            <details className="overflow-hidden rounded-xl border border-mist-100 bg-white p-4 sm:p-5">
              <summary className="cursor-pointer text-base font-bold text-navy-950">What members see now</summary>
              <div className="mt-4">
                <p className="mb-4 font-semibold text-navy-950">{listing.live.content.title}</p>
                <p className="mb-4 text-[15px] leading-6 text-ink">{listing.live.content.summary}</p>
                <ListingFields
                  content={listing.live.content}
                  contact={<p>{listing.live.contactName ?? 'No longer a member'}</p>}
                  registration={{ cin: listing.live.content.cin, gstin: listing.live.content.gstin, certificate: listing.live.certificate, openCertificate: true }}
                  documents={listing.live.documents}
                />
              </div>
            </details>
          ) : null}
        </div>

        <div className="space-y-5">
          <Panel title="Organization">
            <p className="flex flex-wrap items-center gap-2">
              <Link href={`/organizations/${company.slug}`} className={textLinkClass}>{company.name}</Link>
              {company.closed ? <AdminChip tone="danger">Closed</AdminChip> : company.verified ? <AdminChip tone="success">Verified</AdminChip> : <AdminChip tone="danger">Not verified</AdminChip>}
            </p>
            <p className="mt-2 text-sm text-muted">
              Sent {formatAdminDate(shown.submittedAt, true)}{review.submittedByName ? ` by ${review.submittedByName}` : ''}
              {listing.live && !closed ? <><br />Runs until {formatAdminDate(listing.expiresAt)}</> : null}
            </p>
          </Panel>
          <Panel title={REVIEW_COPY.contactTitle}>
            {contact ? (
              <>
                <p className="flex flex-wrap items-center gap-2">
                  <strong className="text-navy-950">{contact.name}</strong>
                  {contact.role ? <AdminChip tone={contact.role === 'owner' || contact.role === 'administrator' ? 'success' : 'neutral'}>{accessRoleLabel(contact.role)}</AdminChip> : null}
                </p>
                {contact.headline ? <p className="mt-1 text-sm text-ink">{contact.headline}</p> : null}
                {contact.slug ? <p className="mt-2 text-sm"><Link href={`/people/${contact.slug}`} className={textLinkClass}>{REVIEW_COPY.openProfile}</Link></p> : null}
              </>
            ) : null}
            {contact?.role ? null : <p className="mt-2 text-sm font-semibold text-red-700">{REVIEW_COPY.contactGone}</p>}
          </Panel>
          {reports.length ? (
            <Panel title={`Reports (${reports.length})`}>
              <ul className="mb-3 space-y-3">
                {reports.map((report) => (
                  <li key={report.id} className="text-sm">
                    <p className="font-semibold text-navy-950">{REPORT_COPY.reasons[report.reason]}</p>
                    {report.details ? <p className="whitespace-pre-line break-words text-ink">{report.details}</p> : null}
                    <p className="text-xs text-muted">{report.reporterName}, {formatAdminDate(report.createdAt)}</p>
                  </li>
                ))}
              </ul>
              <ReviewQuickButton opportunityId={listing.id} kind="resolve_reports" />
            </Panel>
          ) : null}
          {waiting && !closed ? (
            <Panel title="Your decision">
              <ReviewDecisionForm
                key={`${waiting.id}:${waiting.submittedAt}`}
                opportunityId={listing.id}
                versionId={waiting.id}
                submittedAt={waiting.submittedAt!}
                termMonths={listing.termMonths ?? 3}
                featured={listing.featured}
                keptEndDate={listing.running ? formatAdminDate(listing.expiresAt) : null}
              />
            </Panel>
          ) : null}
          {listing.live && !closed ? (
            <Panel title="Featured">
              <ReviewQuickButton opportunityId={listing.id} kind={listing.featured ? 'unfeature' : 'feature'} />
            </Panel>
          ) : null}
          {listing.status !== 'taken_down' ? <Panel title="Take down"><TakeDownForm opportunityId={listing.id} /></Panel> : null}
        </div>
      </div>
    </div>
  )
}
