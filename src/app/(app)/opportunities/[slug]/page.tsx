import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { MobilePageBar } from '@/components/navigation/mobile-page-bar'
import { backLinkClass, buttonClass } from '@/components/ui/interactive-styles'
import { OrganizationLogo } from '@/features/organizations/components/organization-logo'
import { signedAvatarUrls } from '@/features/opportunities/avatars'
import { browseRepository } from '@/features/opportunities/browse-repository'
import { CheckedBadge, FeaturedBadge } from '@/features/opportunities/components/checked-badge'
import { FreeMemberPanel } from '@/features/opportunities/components/free-member-panel'
import { InterestButton } from '@/features/opportunities/components/interest-button'
import { ListingFields } from '@/features/opportunities/components/listing-fields'
import { PersonAvatar } from '@/features/opportunities/components/person-avatar'
import { ReportOpportunityButton } from '@/features/opportunities/components/report-opportunity-button'
import { cardClass, shortDate } from '@/features/opportunities/components/styles'
import { WithdrawButton } from '@/features/opportunities/components/withdraw-button'
import { OPPORTUNITIES_PATH } from '@/features/opportunities/paths'
import { memberCanBrowse, requireOpportunitiesPage } from '@/features/opportunities/server'
import type { OpportunityDetail } from '@/features/opportunities/types'
import { BROWSE_COPY, CHECKED_BADGE_NOTE, INTEREST_COPY, OPPORTUNITIES_NAME, OPPORTUNITY_NOTICE } from '@/features/opportunities/wording'

// The title never names the listing: it would reach members who may not read it.
export const metadata: Metadata = { title: OPPORTUNITIES_NAME, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

export default async function OpportunityPage({ params }: { params: Promise<{ slug: string }> }) {
  const user = await requireOpportunitiesPage()
  // The same answer for every address, so a free member cannot tell which listings exist.
  if (!await memberCanBrowse(user.id)) {
    return (
      <div className="mx-auto w-full max-w-page-wide space-y-4">
        <MobilePageBar backHref={OPPORTUNITIES_PATH} title={OPPORTUNITIES_NAME} />
        <h1 className="text-2xl font-bold tracking-tight text-navy-950 max-md:sr-only">{OPPORTUNITIES_NAME}</h1>
        <FreeMemberPanel />
      </div>
    )
  }

  const listing = await browseRepository.getBySlug(user.id, (await params).slug)
  if (!listing) notFound()
  const [avatars] = await Promise.all([
    signedAvatarUrls([{ key: 'contact', avatarPath: listing.contact.avatarPath }]),
    // A view count that could not be saved never keeps the page from opening.
    browseRepository.recordView(user.id, listing.id).catch(() => undefined),
  ])

  return (
    <div className="mx-auto w-full max-w-page-wide space-y-4">
      <MobilePageBar backHref={OPPORTUNITIES_PATH} title={OPPORTUNITIES_NAME} />
      <Link href={OPPORTUNITIES_PATH} className={`${backLinkClass} max-md:hidden`}><ArrowLeft aria-hidden="true" className="size-4" /> All opportunities</Link>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <article className={cardClass}>
          <header className="mb-4">
            <div className="flex items-start gap-3">
              <OrganizationLogo company={{ ...listing.company, verified: true }} size="lg" />
              <div className="min-w-0">
                <h1 className="break-words text-xl font-bold leading-7 tracking-tight text-navy-950 sm:text-2xl sm:leading-8">{listing.title}</h1>
                <Link href={`/organizations/${listing.company.slug}`} className="text-sm font-semibold text-ocean-700 hover:underline">{listing.company.name}</Link>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5"><CheckedBadge />{listing.featured ? <FeaturedBadge label={BROWSE_COPY.featured} /> : null}</div>
            <p className="mt-1.5 text-sm leading-5 text-muted">{CHECKED_BADGE_NOTE}</p>
            <p className="mt-3 break-words text-base leading-7 text-ink">{listing.summary}</p>
          </header>
          <ListingFields
            content={listing}
            documents={listing.documents}
            contact={(
              <div className="flex items-center gap-3">
                <PersonAvatar name={listing.contact.name} url={avatars.get('contact') ?? null} />
                <div className="min-w-0">
                  {listing.contact.slug
                    ? <Link href={`/people/${listing.contact.slug}`} className="font-semibold text-navy-950 underline-offset-2 hover:underline">{listing.contact.name}</Link>
                    : <span className="font-semibold text-navy-950">{listing.contact.name}</span>}
                  {listing.contact.headline ? <p className="truncate text-sm text-muted">{listing.contact.headline}</p> : null}
                </div>
              </div>
            )}
          />
        </article>
        <aside className="space-y-4 lg:sticky lg:top-24">
          <section aria-label={INTEREST_COPY.button} className={cardClass}>
            <p className="mb-4 text-sm leading-6 text-ink">{OPPORTUNITY_NOTICE}</p>
            <Interest listing={listing} />
          </section>
          {listing.ownOrganization ? null : <ReportOpportunityButton opportunityId={listing.id} reported={listing.reported} />}
        </aside>
      </div>
    </div>
  )
}

function Interest({ listing }: { listing: OpportunityDetail }) {
  if (listing.ownOrganization) return <p className="text-sm font-semibold text-muted">{INTEREST_COPY.ownOrganization}</p>
  const { interest } = listing
  if (!interest && listing.askAgainAfter) return <p role="status" className="text-sm font-semibold text-navy-950">{INTEREST_COPY.askAgain(shortDate(listing.askAgainAfter))}</p>
  if (!interest) return <InterestButton opportunityId={listing.id} />
  if (interest.status === 'accepted') {
    return (
      <div className="grid grid-cols-1 gap-3">
        <p role="status" className="text-sm font-semibold text-emerald-800">{INTEREST_COPY.accepted}</p>
        {interest.conversationId ? <Link href={`/messages/${interest.conversationId}`} className={buttonClass({ size: 'md' })}>{INTEREST_COPY.openConversation}</Link> : null}
      </div>
    )
  }
  return (
    <div className="grid justify-items-start gap-3">
      <p role="status" className="text-sm font-semibold text-navy-950">{INTEREST_COPY.waiting}</p>
      <WithdrawButton interestId={interest.id} about="your request" />
    </div>
  )
}
