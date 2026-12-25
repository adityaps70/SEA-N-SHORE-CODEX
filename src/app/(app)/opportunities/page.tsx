import type { Metadata } from 'next'
import Link from 'next/link'
import { Handshake, Plus } from 'lucide-react'
import { buttonClass, secondaryButtonClass, textLinkClass } from '@/components/ui/interactive-styles'
import { getAccessContext } from '@/features/access/server'
import { canBrowseOpportunities } from '@/features/opportunities/access'
import { browseRepository, type BrowseFilters } from '@/features/opportunities/browse-repository'
import { FreeMemberPanel } from '@/features/opportunities/components/free-member-panel'
import { OpportunityCard } from '@/features/opportunities/components/opportunity-card'
import { cardClass, fieldClass } from '@/features/opportunities/components/styles'
import { MONEY_FILTERS, OPPORTUNITY_TYPE_LABELS, OPPORTUNITY_TYPES, shortRupees } from '@/features/opportunities/options'
import { LIST_YOUR_BUSINESS_PATH, MY_REQUESTS_PATH, OPPORTUNITIES_PATH } from '@/features/opportunities/paths'
import { requireOpportunitiesPage } from '@/features/opportunities/server'
import { BROWSE_COPY, LIST_BUSINESS_COPY, OPPORTUNITIES_NAME, REQUESTS_COPY } from '@/features/opportunities/wording'

export const metadata: Metadata = { title: OPPORTUNITIES_NAME, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

const PAGE_SIZE = 24
type Params = Record<string, string | string[] | undefined>

function text(params: Params, key: string) {
  const value = params[key]
  const one = (Array.isArray(value) ? value[0] : value)?.trim()
  return one && one.length <= 80 ? one : null
}

function readFilters(params: Params): BrowseFilters {
  const money = Number(text(params, 'money'))
  return {
    type: OPPORTUNITY_TYPES.find((type) => type === text(params, 'type')) ?? null,
    sector: text(params, 'sector'),
    city: text(params, 'city'),
    money: MONEY_FILTERS.find((amount) => amount === money) ?? null,
  }
}

function pageHref(filters: BrowseFilters, page: number) {
  const query = new URLSearchParams(Object.entries(filters).flatMap(([key, value]) => (value ? [[key, String(value)]] : [])))
  if (page > 1) query.set('page', String(page))
  return `${OPPORTUNITIES_PATH}${query.size ? `?${query}` : ''}`
}

export default async function OpportunitiesPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireOpportunitiesPage()
  const access = await getAccessContext(user.id)
  const canBrowse = canBrowseOpportunities(access)
  return (
    <div className="mx-auto w-full max-w-page-wide space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-ocean-700 max-md:hidden">{BROWSE_COPY.eyebrow}</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-950">{OPPORTUNITIES_NAME}</h1>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-muted">{BROWSE_COPY.intro}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {access.accountActive ? <Link href={LIST_YOUR_BUSINESS_PATH} className={secondaryButtonClass}><Plus aria-hidden="true" className="size-4" /> {LIST_BUSINESS_COPY.button}</Link> : null}
          {canBrowse ? <Link href={MY_REQUESTS_PATH} className={secondaryButtonClass}>{REQUESTS_COPY.title}</Link> : null}
        </div>
      </header>
      {canBrowse ? await Listings({ viewerId: user.id, params: await searchParams }) : <FreeMemberPanel />}
    </div>
  )
}

/** Only for a member who may browse: nothing about a listing is read for anyone else. */
async function Listings({ viewerId, params }: { viewerId: string; params: Params }) {
  const filters = readFilters(params)
  const page = Math.min(Math.max(1, Math.floor(Number(text(params, 'page')) || 1)), 1000)
  const loaded = await Promise.all([
    browseRepository.list(viewerId, filters, { limit: PAGE_SIZE + 1, offset: (page - 1) * PAGE_SIZE }),
    browseRepository.filterOptions(viewerId),
  ]).catch((error: unknown) => {
    console.error('[opportunities_list_failed]', { code: (error as { code?: string } | null)?.code ?? null })
    return null
  })
  if (!loaded) return <p role="alert" className={`${cardClass} text-sm font-semibold text-navy-950`}>{BROWSE_COPY.loadFailed}</p>
  const [found, options] = loaded
  const cards = found.slice(0, PAGE_SIZE)
  const filtered = Object.values(filters).some(Boolean)
  // A bookmarked filter stays selected even when nothing on the list has it any more.
  const withChosen = (values: string[], chosen: string | null | undefined) => (chosen && !values.some((value) => value.toLowerCase() === chosen.toLowerCase()) ? [...values, chosen] : values)
  const same = (values: string[], chosen: string | null | undefined) => values.find((value) => value.toLowerCase() === chosen?.toLowerCase()) ?? ''
  const cities = withChosen(options.cities, filters.city)

  return (
    <>
      {filtered || cards.length ? (
        <form method="get" action={OPPORTUNITIES_PATH} className={cardClass}>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-[repeat(4,minmax(0,1fr))_auto] md:items-end">
            <label className="grid gap-1 text-sm font-semibold text-navy-950">
              Type
              <select name="type" defaultValue={filters.type ?? ''} className={`${fieldClass} font-normal`}>
                <option value="">All types</option>
                {OPPORTUNITY_TYPES.map((type) => <option key={type} value={type}>{OPPORTUNITY_TYPE_LABELS[type]}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm font-semibold text-navy-950">
              Sector
              <select name="sector" defaultValue={filters.sector ?? ''} className={`${fieldClass} font-normal`}>
                <option value="">All sectors</option>
                {withChosen(options.sectors, filters.sector).map((sector) => <option key={sector} value={sector}>{sector}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm font-semibold text-navy-950">
              City or region
              <select name="city" defaultValue={same(cities, filters.city)} className={`${fieldClass} font-normal`}>
                <option value="">Anywhere</option>
                {cities.map((city) => <option key={city} value={city}>{city}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm font-semibold text-navy-950">
              Money asked
              <select name="money" defaultValue={filters.money ?? ''} aria-describedby="money-hint" className={`${fieldClass} font-normal`}>
                <option value="">Any amount</option>
                {MONEY_FILTERS.map((amount) => <option key={amount} value={amount}>Up to {shortRupees(amount)}</option>)}
              </select>
            </label>
            <div className="col-span-2 flex items-center gap-4 md:col-span-1">
              <button type="submit" className={`${buttonClass({ size: 'sm' })} min-h-11 max-md:flex-1`}>Show</button>
              {filtered ? <Link href={OPPORTUNITIES_PATH} className={textLinkClass}>Clear</Link> : null}
            </div>
          </div>
          <p id="money-hint" className="mt-2 text-xs leading-5 text-muted">{BROWSE_COPY.moneyFilterHint}</p>
        </form>
      ) : null}

      {cards.length ? (
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {cards.map((card) => <li key={card.id}><OpportunityCard card={card} /></li>)}
        </ul>
      ) : (
        <section className={`${cardClass} py-10 text-center`}>
          <Handshake aria-hidden="true" className="mx-auto size-7 text-ocean-700" />
          <p className="mt-3 font-semibold text-navy-950">{filtered ? BROWSE_COPY.noMatchTitle : BROWSE_COPY.emptyTitle}</p>
          <p className="mt-1 text-sm text-muted">{filtered ? BROWSE_COPY.noMatchText : BROWSE_COPY.emptyText}</p>
        </section>
      )}

      {page > 1 || found.length > PAGE_SIZE ? (
        <nav aria-label="Pages" className="flex items-center justify-between gap-3">
          {page > 1 ? <Link href={pageHref(filters, page - 1)} className={secondaryButtonClass}>Previous</Link> : <span />}
          {found.length > PAGE_SIZE ? <Link href={pageHref(filters, page + 1)} className={secondaryButtonClass}>Next</Link> : <span />}
        </nav>
      ) : null}
    </>
  )
}
