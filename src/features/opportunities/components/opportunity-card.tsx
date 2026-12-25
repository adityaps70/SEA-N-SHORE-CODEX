import Link from 'next/link'
import { MapPin } from 'lucide-react'
import { OrganizationLogo } from '@/features/organizations/components/organization-logo'
import { OPPORTUNITY_TYPE_LABELS, rupeeRange } from '../options'
import { opportunityHref } from '../paths'
import type { OpportunityCard as Card } from '../types'
import { BROWSE_COPY, MONEY_LABELS } from '../wording'
import { CheckedBadge, FeaturedBadge } from './checked-badge'
import { cardClass } from './styles'

const SHOWN_REGIONS = 3

export function OpportunityCard({ card }: { card: Card }) {
  const money = [
    [MONEY_LABELS.joiningFee, rupeeRange(card.joiningFeeFrom, card.joiningFeeTo)],
    [MONEY_LABELS.setupCost, rupeeRange(card.setupCostFrom, card.setupCostTo)],
  ].filter((entry) => entry[1])
  const more = card.regions.length - SHOWN_REGIONS
  return (
    <Link href={opportunityHref(card.slug)} prefetch={false} className={`${cardClass} flex h-full flex-col transition hover:border-ocean-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ocean-500`}>
      <span className="flex items-start gap-3">
        <OrganizationLogo company={{ ...card.company, verified: true }} size="md" />
        <span className="min-w-0 flex-1">
          <span className="block break-words text-base font-bold leading-6 text-navy-950">{card.title}</span>
          <span className="block truncate text-sm text-muted">{card.company.name}</span>
        </span>
      </span>
      <span className="mt-3 flex flex-wrap gap-1.5">
        {card.featured ? <FeaturedBadge label={BROWSE_COPY.featured} /> : null}
        <CheckedBadge />
        <span className="rounded-full bg-mist-100 px-2.5 py-1 text-xs font-semibold text-navy-900">{OPPORTUNITY_TYPE_LABELS[card.opportunityType]}</span>
        <span className="rounded-full bg-mist-100 px-2.5 py-1 text-xs font-semibold text-navy-900">{card.sector}</span>
      </span>
      <span className="mt-3 line-clamp-3 break-words text-[15px] leading-6 text-ink">{card.summary}</span>
      <span className="mt-auto block pt-3">
        <span className="flex items-start gap-1.5 text-sm text-muted">
          <MapPin aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{card.regions.slice(0, SHOWN_REGIONS).join(', ')}{more > 0 ? ` and ${more} more` : ''}</span>
        </span>
        <span className="mt-2 block border-t border-mist-100 pt-2 text-sm">
          {money.length ? money.map(([label, range]) => (
            <span key={label} className="flex flex-wrap justify-between gap-x-3"><span className="text-muted">{label}</span><span className="font-semibold text-navy-950">{range}</span></span>
          )) : <span className="text-muted">{BROWSE_COPY.noFigures}</span>}
        </span>
      </span>
    </Link>
  )
}
