import type { ReactNode } from 'react'
import { BadgeIndianRupee, Crown, InfinityIcon, RotateCcw } from 'lucide-react'
import type { FoundingCardState } from '../founding-member-repository'

/**
 * The Founding Member card (owner, 29 Dec 2026): sold on the website only, next to Creator Pro at ₹99 a month and ₹999
 * a year (which do not change). ₹50,000 once, GST included; Creator Pro for life; the Founding Member badge; a full
 * refund within 7 days. The real places left out of the limit and the last date from the Admin setting, or "Sold out"
 * with no buy button. `action` is the button or checkout for the page it is on; it is not shown when sold out.
 */

export const FOUNDING_CARD_ANCHOR = 'founding-member'
export const FOUNDING_PLAN_RETURN_PATH = `/settings/billing?plan=founding_member#${FOUNDING_CARD_ANCHOR}`

export function foundingPlacesLine(state: Extract<FoundingCardState, { visible: true }>) {
  if (state.seatsLeft <= 0) return `All ${state.seatLimit} places are taken`
  return `${state.seatsLeft} of ${state.seatLimit} ${state.seatLimit === 1 ? 'place' : 'places'} left`
}

const INDIA_DATE = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })

/**
 * The last date to buy, from the Admin setting (`founding_member_plan.endsAt`), never fixed text: "Available until
 * 31 March 2027". Formatted in India time, so an end at 11:59 PM IST (18:29 UTC) shows that day.
 */
export function foundingAvailableUntil(endsAt: string) {
  return `Available until ${INDIA_DATE.format(new Date(endsAt))}`
}

const BENEFITS = [
  { icon: InfinityIcon, text: 'Creator Pro for life: no renewals' },
  { icon: Crown, text: 'Founding Member badge next to your name' },
  { icon: RotateCcw, text: 'Full refund if you ask within 7 days' },
] as const

export function FoundingMemberCard({
  state,
  action,
  headingLevel = 'h2',
}: {
  state: Extract<FoundingCardState, { visible: true }>
  action?: ReactNode
  headingLevel?: 'h2' | 'h3'
}) {
  const Heading = headingLevel
  const soldOut = state.status === 'sold_out'
  return (
    <section
      id={FOUNDING_CARD_ANCHOR}
      aria-labelledby={`${FOUNDING_CARD_ANCHOR}-heading`}
      className="scroll-mt-24 rounded-[1.75rem] border border-amber-200 bg-gradient-to-br from-amber-50 via-white to-white p-5 shadow-[var(--shadow-card)] sm:p-8"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-[0.16em] text-amber-800">
            <Crown aria-hidden="true" className="size-4" /> Limited places
          </p>
          <Heading id={`${FOUNDING_CARD_ANCHOR}-heading`} className="mt-1 text-2xl font-bold text-navy-950">Founding Member</Heading>
          <p className="mt-1 text-sm leading-6 text-muted">Back Sea N Shore from the start and keep Creator Pro for life.</p>
        </div>
        {state.status === 'member' ? (
          <span className="rounded-full bg-amber-100 px-3 py-1 text-sm font-bold text-amber-900">Your plan</span>
        ) : soldOut ? (
          <span className="rounded-full bg-mist-100 px-3 py-1 text-sm font-bold text-navy-950">Sold out</span>
        ) : (
          <span className="rounded-full bg-amber-100 px-3 py-1 text-sm font-bold text-amber-900">{foundingPlacesLine(state)}</span>
        )}
      </div>

      <p className="mt-5 flex flex-wrap items-baseline gap-x-2">
        <BadgeIndianRupee aria-hidden="true" className="size-5 self-center text-amber-800" />
        <span className="text-3xl font-bold text-navy-950">₹50,000</span>
        <span className="text-sm font-semibold text-muted">once · GST included</span>
      </p>

      <ul className="mt-4 grid gap-2 sm:grid-cols-3">
        {BENEFITS.map(({ icon: Icon, text }) => (
          <li key={text} className="flex items-start gap-2 rounded-xl border border-amber-100 bg-white/80 p-3 text-sm leading-6 text-navy-950">
            <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-700" />
            {text}
          </li>
        ))}
      </ul>

      {soldOut ? (
        <p className="mt-5 text-sm font-semibold text-navy-950">Sold out. Every Founding Member place has been taken.</p>
      ) : state.status === 'open' ? (
        <>
          <p className="mt-4 text-sm font-semibold text-navy-950">{foundingAvailableUntil(state.endsAt)}</p>
          <p className="mt-1 text-sm leading-6 text-muted">{foundingPlacesLine(state)}. Creator Pro at ₹99 a month or ₹999 a year stays available as it is.</p>
        </>
      ) : null}

      {!soldOut && action ? <div className="mt-5">{action}</div> : null}
    </section>
  )
}
