import Link from 'next/link'
import { notFound } from 'next/navigation'
import { BadgeCheck, CalendarDays, MapPin, Monitor, Ticket } from 'lucide-react'
import { buttonClass, textLinkClass } from '@/components/ui/interactive-styles'
import { cn } from '@/lib/cn'
import { calendarEventRepository } from '@/features/events/calendar-repository'
import type { PublicCalendarEvent } from '@/features/events/calendar-types'
import { EventAboutText } from '@/features/events/components/event-about-text'
import { EventShareButton } from '@/features/events/components/event-share-button'
import { eventDetailDateLine } from '@/features/events/event-dates'
import { eventFormatLabel, eventPriceLabel, eventPublisherHref } from '@/features/events/event-labels'
import { eventJsonLd, eventPath } from '@/features/events/event-seo'
import { siteOrigin } from '@/features/learning/course-seo'
import { authHrefWithReturn } from '@/lib/auth/return-path'
import { jsonLd } from '@/lib/seo/meta'
import { cdnImageSrcSet } from '@/lib/media-cdn/cdn-url'
import { dateRange, dateTime, titleCase } from './signed-in-page'

/** Registration as a visitor sees it: whether a member could register now. */
export function publicRegistrationLabel(event: Pick<PublicCalendarEvent, 'isPast' | 'status' | 'registrationOpen' | 'capacity' | 'attendeeCount'>) {
  if (event.status === 'cancelled') return 'Event cancelled'
  if (event.isPast) return 'Event ended'
  if (event.capacity !== null && event.attendeeCount >= event.capacity) return 'Event full'
  return event.registrationOpen ? 'Registration open' : 'Registration closed'
}

function HostLine({ event }: { event: PublicCalendarEvent }) {
  // A member host who keeps their profile out of search engines is not named to visitors.
  if (!event.publisherName) return <span className="font-bold text-navy-950">a Sea N Shore member</span>
  const href = eventPublisherHref(event)
  return (
    <>
      {href ? (
        <Link href={href} className={textLinkClass}>{event.publisherName}</Link>
      ) : (
        <span className="font-bold text-navy-950">{event.publisherName}</span>
      )}
      {event.publisherVerified ? (
        <BadgeCheck aria-label={event.publisherType === 'organization' ? 'Verified organization' : 'Verified host'} className="ml-1 inline size-4 align-[-2px] text-ocean-700" />
      ) : null}
    </>
  )
}

/**
 * SEO round 1 (6): the event page for signed-out visitors and search engines. Read-only: what the host
 * published (title, date, place, host, price, description, agenda, speakers, topics). It reads nothing about a
 * viewer and never shows the joining link, attendee names, the registrations list or the calendar download.
 * Registering needs sign-in, which brings the visitor back to this page.
 */
export async function PublicEventPage({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params
  const event = await calendarEventRepository.getPublicEvent(eventId)
  if (!event) notFound()

  const path = eventPath(event.id)
  const place = [event.locationName, event.locationAddress, event.city, event.country].filter(Boolean).join(', ')
  const isPaidEvent = event.pricing === 'paid'
  const priceLabel = eventPriceLabel(event)
  const registrationLabel = publicRegistrationLabel(event)
  const canRegister = registrationLabel === 'Registration open'
  const placeLine = event.format === 'online'
    ? 'Online'
    : `${place || 'Venue to be confirmed'}${event.format === 'hybrid' ? ' · also online' : ''}`

  return (
    <div className="mx-auto w-full max-w-page-wide space-y-6 py-2 sm:px-6 sm:py-6 max-md:py-0">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(eventJsonLd(event, siteOrigin())) }} />
      <article className="overflow-hidden rounded-[2rem] border border-mist-100 bg-white shadow-[var(--shadow-card)] max-md:-mx-4 max-md:rounded-none max-md:border-0 max-md:shadow-none">
        {event.bannerUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- only organizer supplied public/signed display URLs are stored
          <img src={event.bannerUrl} srcSet={cdnImageSrcSet(event.bannerUrl)} sizes="(max-width: 768px) 100vw, 1024px" alt="" className="max-h-80 w-full object-cover max-md:aspect-[16/9] max-md:max-h-56" />
        ) : <div className="h-36 bg-gradient-to-br from-navy-950 via-navy-800 to-teal-700 max-md:h-28" />}
        <div className="grid gap-8 p-6 sm:p-8 lg:grid-cols-[1fr_300px] max-md:gap-6 max-md:p-4">
          <div className="min-w-0">
            {event.status === 'cancelled' ? (
              <p role="status" className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-800">This event has been cancelled.</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-bold text-teal-800">{eventFormatLabel(event.format)}</span>
              <span className={`rounded-full px-3 py-1 text-xs font-bold ${isPaidEvent ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-800'}`}>{isPaidEvent ? `Paid · ${priceLabel}` : 'Free'}</span>
              <span className="rounded-full bg-navy-50 px-3 py-1 text-xs font-bold text-navy-700">{titleCase(event.category)}</span>
              <span className="rounded-full bg-mist-50 px-3 py-1 text-xs font-bold text-navy-700">{titleCase(event.eventType)}</span>
            </div>

            <h1 className="mt-4 text-3xl font-bold tracking-tight text-navy-950 sm:text-4xl max-md:text-[22px] max-md:leading-7">{event.title}</h1>
            <p className="mt-2 text-[13px] font-bold uppercase tracking-wide text-amber-700">{eventDetailDateLine(event.startAt, event.endAt, event.timezone)}</p>
            <p className="mt-2 text-[15px] text-ink">Hosted by <HostLine event={event} /></p>
            {event.summary ? <p className="mt-3 text-lg leading-8 text-navy-700 max-md:text-base max-md:leading-7">{event.summary}</p> : null}

            <div className="mt-6 grid gap-3 rounded-2xl bg-mist-50 p-5 text-sm text-navy-800 sm:grid-cols-2">
              <span className="flex gap-2"><CalendarDays aria-hidden="true" className="h-4 w-4 shrink-0 text-teal-700" />{dateRange(event.startAt, event.endAt, event.timezone)}</span>
              <span className="flex gap-2">{event.format === 'online' ? <Monitor aria-hidden="true" className="h-4 w-4 shrink-0 text-teal-700" /> : <MapPin aria-hidden="true" className="h-4 w-4 shrink-0 text-teal-700" />}{placeLine}</span>
              <span className="flex gap-2"><Ticket aria-hidden="true" className="h-4 w-4 shrink-0 text-teal-700" />{isPaidEvent ? `Ticket: ${priceLabel}` : 'Free to attend'}</span>
              <span>Timezone: {event.timezone}</span>
            </div>

            {event.description ? (
              <section aria-labelledby="event-about" className="mt-8">
                <h2 id="event-about" className="text-lg font-bold text-navy-950">About this event</h2>
                <div className="mt-2 text-sm leading-7 text-navy-800"><EventAboutText text={event.description} /></div>
              </section>
            ) : null}

            {event.agenda.length ? (
              <section aria-labelledby="event-agenda" className="mt-8">
                <h2 id="event-agenda" className="text-lg font-bold text-navy-950">Agenda</h2>
                <ol className="mt-3 space-y-2">
                  {event.agenda.map((item, index) => (
                    <li key={`${index}-${item}`} className="flex gap-3 rounded-xl bg-mist-50 px-4 py-3 text-sm text-navy-800">
                      <span className="font-bold text-teal-700">{String(index + 1).padStart(2, '0')}</span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}

            {event.speakerDetails.length ? (
              <section aria-labelledby="event-speakers" className="mt-8">
                <h2 id="event-speakers" className="text-lg font-bold text-navy-950">Speakers</h2>
                <ul className="mt-3 grid gap-3 sm:grid-cols-2">
                  {event.speakerDetails.map((speaker) => (
                    <li key={`${speaker.name}-${speaker.organization}`} className="rounded-xl border border-mist-100 p-4">
                      <p className="font-bold text-navy-950">{speaker.name}</p>
                      {speaker.title ? <p className="mt-1 text-sm text-navy-700">{speaker.title}</p> : null}
                      {speaker.organization ? <p className="text-xs text-muted">{speaker.organization}</p> : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : event.speakers.length ? (
              <section aria-labelledby="event-speakers" className="mt-8">
                <h2 id="event-speakers" className="text-lg font-bold text-navy-950">Speakers</h2>
                <p className="mt-2 text-sm text-navy-700">{event.speakers.join(' · ')}</p>
              </section>
            ) : null}

            {event.topics.length ? (
              <section aria-labelledby="event-topics" className="mt-8">
                <h2 id="event-topics" className="text-lg font-bold text-navy-950">What you&apos;ll learn</h2>
                <ul className="mt-2 flex flex-wrap gap-2">
                  {event.topics.map((topic) => <li key={topic} className="rounded-lg bg-teal-50 px-3 py-1.5 text-sm font-medium text-teal-800">{topic}</li>)}
                </ul>
              </section>
            ) : null}
          </div>

          <aside aria-label="Registration" className="space-y-4 rounded-2xl border border-mist-100 bg-white p-5 shadow-sm lg:sticky lg:top-24 lg:self-start max-md:-mx-4 max-md:rounded-none max-md:border-0 max-md:border-t-8 max-md:border-mist-100 max-md:px-4 max-md:shadow-none">
            <div className="rounded-xl bg-mist-50 p-3 text-xs leading-5 text-navy-700">
              <p className="font-bold text-navy-900">Registration</p>
              <p className={canRegister ? 'font-semibold text-emerald-700' : 'font-semibold text-navy-800'}>{registrationLabel}</p>
              {event.registrationClosesAt && canRegister ? <p>Registration closes {dateTime(event.registrationClosesAt, event.timezone)}</p> : null}
              <p className="mt-1 font-semibold text-navy-900">{isPaidEvent ? `Ticket price: ${priceLabel}` : 'Free event'}</p>
            </div>
            {canRegister ? (
              <div className="space-y-2">
                <Link href={authHrefWithReturn('/auth/sign-in', path)} className={cn(buttonClass(), 'w-full')}>Sign in to register</Link>
                <p className="text-center text-xs text-muted">
                  New to Sea N Shore?{' '}
                  <Link href={authHrefWithReturn('/auth/sign-up', path)} className={textLinkClass}>Create a free account</Link>
                </p>
              </div>
            ) : null}
            {event.format !== 'in_person' && !event.isPast && event.status !== 'cancelled' ? (
              <p className="text-xs leading-5 text-muted">The joining link is shared with registered attendees.</p>
            ) : null}
            <EventShareButton title={event.title} />
          </aside>
        </div>
      </article>
    </div>
  )
}
