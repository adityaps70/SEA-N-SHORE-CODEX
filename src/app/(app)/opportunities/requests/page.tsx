import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft, Handshake } from 'lucide-react'
import { MobilePageBar } from '@/components/navigation/mobile-page-bar'
import { backLinkClass, primaryButtonClass, textLinkClass } from '@/components/ui/interactive-styles'
import { cardClass, shortDate } from '@/features/opportunities/components/styles'
import { HelpLink } from '@/features/opportunities/components/help-link'
import { WithdrawButton } from '@/features/opportunities/components/withdraw-button'
import { interestRepository } from '@/features/opportunities/interest-repository'
import type { InterestStatus } from '@/features/opportunities/options'
import { OPPORTUNITIES_PATH, opportunityHref } from '@/features/opportunities/paths'
import { memberCanBrowse, requireOpportunitiesPage } from '@/features/opportunities/server'
import { FREE_MEMBER_COPY, HELP_COPY, INTEREST_COPY, REQUESTS_COPY } from '@/features/opportunities/wording'

export const metadata: Metadata = { title: REQUESTS_COPY.title, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

const TONES: Record<InterestStatus, string> = {
  waiting: 'bg-amber-50 text-amber-900',
  accepted: 'bg-emerald-50 text-emerald-800',
  declined: 'bg-mist-100 text-navy-900',
  withdrawn: 'bg-mist-100 text-navy-900',
}

/** The member's own requests. A member whose plan ended still sees them, without any listing data. */
export default async function MyRequestsPage() {
  const user = await requireOpportunitiesPage()
  const canBrowse = await memberCanBrowse(user.id)
  const requests = await interestRepository.listForMember(user.id, canBrowse)

  return (
    <div className="mx-auto w-full max-w-page-narrow space-y-4">
      <MobilePageBar backHref={OPPORTUNITIES_PATH} title={REQUESTS_COPY.title} />
      <header className="max-md:hidden">
        <Link href={OPPORTUNITIES_PATH} className={backLinkClass}><ArrowLeft aria-hidden="true" className="size-4" /> All opportunities</Link>
        <h1 className="mt-3 text-2xl font-bold tracking-tight text-navy-950">{REQUESTS_COPY.title}</h1>
      </header>
      <p className="text-sm leading-6 text-muted">{REQUESTS_COPY.intro}</p>
      {!canBrowse && requests.length ? (
        <p className="rounded-xl bg-mist-100 px-4 py-3 text-sm text-navy-950">{REQUESTS_COPY.hiddenListing} <Link href="/plans" className={textLinkClass}>{FREE_MEMBER_COPY.link}</Link></p>
      ) : null}
      {requests.length ? <p className="text-sm leading-6 text-muted">{HELP_COPY.text}</p> : null}
      {requests.length ? (
        <ul className="grid grid-cols-1 gap-3">
          {requests.map((request) => (
            <li key={request.id} className={cardClass}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  {request.listing ? (
                    <>
                      <Link href={opportunityHref(request.listing.slug)} prefetch={false} className="break-words font-semibold text-navy-950 underline-offset-2 hover:underline">{request.listing.title}</Link>
                      <p className="text-sm text-muted">{request.listing.companyName}</p>
                    </>
                  ) : <p className="font-semibold text-navy-950">{canBrowse ? REQUESTS_COPY.listingGone : `Request of ${shortDate(request.createdAt)}`}</p>}
                </div>
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${TONES[request.status]}`}>{REQUESTS_COPY.status[request.status]}</span>
              </div>
              <p className="mt-2 text-sm leading-6 text-ink">{REQUESTS_COPY.statusText[request.status]}</p>
              {request.note ? <p className="mt-2 whitespace-pre-line break-words rounded-xl bg-mist-50 px-3.5 py-2.5 text-sm leading-6 text-ink">{request.note}</p> : null}
              <p className="mt-2 text-xs text-muted">Sent {shortDate(request.createdAt)}{request.status === 'accepted' || request.status === 'declined' ? `, answered ${shortDate(request.decidedAt)}` : ''}</p>
              {request.status === 'waiting' ? <div className="mt-3"><WithdrawButton interestId={request.id} about={request.listing?.title ?? 'this request'} /></div> : null}
              {request.conversationId ? <Link href={`/messages/${request.conversationId}`} className={`${primaryButtonClass} mt-3`}>{INTEREST_COPY.openConversation}</Link> : null}
              <p className="mt-3 border-t border-mist-100 pt-3 text-sm"><HelpLink listing={request.listing?.title ?? null} /></p>
            </li>
          ))}
        </ul>
      ) : (
        <section className={`${cardClass} py-10 text-center`}>
          <Handshake aria-hidden="true" className="mx-auto size-7 text-ocean-700" />
          <p className="mt-3 font-semibold text-navy-950">{REQUESTS_COPY.emptyTitle}</p>
          <p className="mt-1 text-sm text-muted">{REQUESTS_COPY.emptyText}</p>
        </section>
      )}
    </div>
  )
}
