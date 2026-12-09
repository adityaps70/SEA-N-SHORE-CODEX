import type { Metadata } from 'next'
import { isMediaImageLink } from '@/lib/images/media-image-route'
import { cdnImageUrlForWidth, isCdnImageUrl } from '@/lib/media-cdn/cdn-url'
import { indexableMetadata, metaDescription } from '@/lib/seo/meta'
import type { CalendarEvent } from './calendar-types'

/**
 * Round H (H5): search metadata and schema.org Event data for an event page (/events/<id>).
 * The online joining link is never published: the virtual location points at the event page itself.
 */
type EventSeoInput = Pick<
  CalendarEvent,
  | 'id' | 'title' | 'summary' | 'description' | 'status' | 'format' | 'startAt' | 'endAt'
  | 'locationName' | 'locationAddress' | 'city' | 'country' | 'bannerUrl'
  | 'publisherType' | 'publisherSlug'
  | 'pricing' | 'priceMinor' | 'currency' | 'registrationOpen'
> & {
  /** SEO round 1 (6): null for a member host who keeps their profile out of search engines (no organizer). */
  publisherName: string | null
}

const ATTENDANCE_MODE: Record<CalendarEvent['format'], string> = {
  online: 'https://schema.org/OnlineEventAttendanceMode',
  in_person: 'https://schema.org/OfflineEventAttendanceMode',
  hybrid: 'https://schema.org/MixedEventAttendanceMode',
}

const EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** SEO round 1 (6): event ids are UUIDs; anything else is not found without a database read. */
export function isEventId(value: string) {
  return EVENT_ID.test(value)
}

export function eventPath(eventId: string) {
  return `/events/${eventId}`
}

export function eventMetaDescription(event: Pick<EventSeoInput, 'summary' | 'description'>) {
  return metaDescription(event.summary, event.description)
}

export function eventMetadata(event: EventSeoInput & { isPast?: boolean }): Metadata {
  const metadata = indexableMetadata({ title: event.title, description: eventMetaDescription(event), path: eventPath(event.id) })
  // SEO round 1 (6): an ended event's page stays readable but asks search engines not to list it.
  return event.isPast ? { ...metadata, robots: { index: false, follow: true } } : metadata
}

/** A banner address that stays valid: the stable first-party link, or an older plain https address. */
function bannerAddress(bannerUrl: string | null, origin: string) {
  if (!bannerUrl) return null
  if (isMediaImageLink(bannerUrl)) return `${origin}${bannerUrl}`
  // Round P3: a CDN banner is signed for 30 to 60 days, like the stable link.
  if (isCdnImageUrl(bannerUrl)) return `${origin}${cdnImageUrlForWidth(bannerUrl, 1600)}`
  return /^https:\/\//i.test(bannerUrl) && !/[?&]X-Amz-/i.test(bannerUrl) ? bannerUrl : null
}

function place(event: EventSeoInput) {
  const address = {
    '@type': 'PostalAddress',
    ...(event.locationAddress ? { streetAddress: event.locationAddress } : {}),
    ...(event.city ? { addressLocality: event.city } : {}),
    ...(event.country ? { addressCountry: event.country } : {}),
  }
  const name = event.locationName || event.city || event.country
  return {
    '@type': 'Place',
    ...(name ? { name } : {}),
    address,
  }
}

function priceOffer(event: EventSeoInput, url: string) {
  if (event.pricing !== 'paid' || !event.priceMinor || !event.currency) return null
  return {
    '@type': 'Offer',
    url,
    // Stored in minor units (paise / cents).
    price: (event.priceMinor / 100).toFixed(2),
    priceCurrency: event.currency,
    ...(event.registrationOpen ? { availability: 'https://schema.org/InStock' } : {}),
  }
}

export function eventJsonLd(event: EventSeoInput, origin: string) {
  const url = `${origin}${eventPath(encodeURIComponent(event.id))}`
  const virtual = { '@type': 'VirtualLocation', url }
  const location = event.format === 'online' ? virtual : event.format === 'hybrid' ? [place(event), virtual] : place(event)
  const organizerUrl = event.publisherType === 'organization' && event.publisherSlug
    ? `${origin}/organizations/${encodeURIComponent(event.publisherSlug)}`
    : null
  const description = eventMetaDescription(event)
  const image = bannerAddress(event.bannerUrl, origin)
  const offers = priceOffer(event, url)
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: event.title,
    url,
    startDate: event.startAt,
    endDate: event.endAt,
    eventStatus: event.status === 'cancelled' ? 'https://schema.org/EventCancelled' : 'https://schema.org/EventScheduled',
    eventAttendanceMode: ATTENDANCE_MODE[event.format],
    location,
    ...(event.publisherName ? {
      organizer: {
        '@type': event.publisherType === 'organization' ? 'Organization' : 'Person',
        name: event.publisherName,
        ...(organizerUrl ? { url: organizerUrl } : {}),
      },
    } : {}),
    ...(description ? { description } : {}),
    ...(image ? { image: [image] } : {}),
    ...(offers ? { offers } : {}),
  }
}
