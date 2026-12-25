import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { calendarEventRepository } from '@/features/events/calendar-repository'
import {
  CALENDAR_EVENT_CATEGORIES,
  CALENDAR_EVENT_FORMATS,
  CALENDAR_EVENT_TYPES,
  type CalendarEvent,
  type CalendarEventCategory,
  type CalendarEventFilters,
  type CalendarEventFormat,
  type CalendarEventType,
  type CalendarSpeakerDetail,
} from '@/features/events/calendar-types'
import { eventPriceLabel } from '@/features/events/event-labels'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1, batch 4): Events, read and joined with the website's own event code (features/events) for the
 * member behind the bearer token: the same visibility (published events, a host's plan, drafts only for their
 * managers), the same joining-link rule (only hosts and registered attendees get it), capacity, registration window
 * and closed-registration rules. Hosting (create, edit, attendees) stays on the website.
 *
 * Payments are not in the app. A paid in-person event shows its price and `webUrl`; attending one answers 409
 * payment_required with the same `webUrl`. A paid online or hybrid event never points at the website (app stores
 * object to sending members to buy digital access elsewhere): `webUrl` is '', `actions.buyOnWebsite` is false,
 * `actions.ticketsUnavailable` is true while tickets are on sale, and attending answers 409 conflict "Tickets for
 * this event aren't available in the app." `pricing: 'paid'` and `priceLabel` still say it is paid. A member who
 * already holds a ticket gets the joining link as before. A paid seat can't be withdrawn here (the website's words:
 * the organiser and the Sea N Shore team handle refunds).
 *
 * GET  /events[?view=upcoming|for-you|past][&q=][&category=][&eventType=][&format=]
 *      → { view, events: MobileEvent[] }   upcoming (default, up to 100) and past (up to 30) take the filters;
 *        for-you is the website's "For you" tab (no filters): { view: 'for-you', available: false, events: [] } when the
 *        website has it switched off for this member
 * GET  /events/my                → { upcoming: MobileEvent[], past: MobileEvent[], hosting: MobileEvent[] }  events the
 *      member is attending; `hosting` (parity D1) is My Activities › Events › Hosting: the first 6 events the member
 *      hosts or manages, in the website's order (upcoming first), drafts and cancelled events included as the website
 *      lists them ("Manage hosted events" stays on the website)
 * GET  /events/:id               → { event: MobileEventDetail }
 * POST /events/:id/attend        → { event: MobileEventDetail }  free events only
 * POST /events/:id/withdraw      → { event: MobileEventDetail | null }  unpaid seats only
 *
 * Errors: 404 not_found (no such event, or not visible to this member), 403 not_permitted (the account can't attend
 * events), 409 conflict (registration closed, full, the host, a paid seat), 409 payment_required (paid in-person event; paid online or hybrid is 409 conflict, no link). Never
 * 401 for these: the app signs out on 401.
 */
export type MobileEventRegistration = 'open' | 'full' | 'closed' | 'ended'

export type MobileEvent = {
  id: string
  title: string
  summary: string
  category: CalendarEventCategory
  eventType: CalendarEventType
  format: CalendarEventFormat
  status: CalendarEvent['status']
  startAt: string
  endAt: string
  timezone: string
  location: { name: string | null; address: string | null; city: string | null; country: string | null }
  /** A signed link, or null. */
  bannerUrl: string | null
  /** Who publishes it: a member or an organisation (`slug` links to /people/:slug or /organizations/:slug). */
  publisher: { type: 'personal' | 'organization'; name: string; slug: string | null; verified: boolean }
  pricing: 'free' | 'paid'
  /** The website's label: 'Free', 'Paid' or the formatted price. */
  priceLabel: string
  capacity: number | null
  attendeeCount: number
  seatsLeft: number | null
  /** The website's registration badge (app/(public)/events/[eventId]/signed-in-page.tsx). */
  registration: MobileEventRegistration
  viewer: { attending: boolean; paid: boolean; host: boolean }
  /** The event on the website: paid in-person tickets are bought there. '' for a paid online or hybrid event. */
  webUrl: string
}

export type MobileEventDetail = MobileEvent & {
  description: string
  topics: string[]
  agenda: string[]
  speakers: string[]
  speakerDetails: CalendarSpeakerDetail[]
  registrationClosesAt: string | null
  /** Only for the host and registered attendees of a live, published event (the website's rule); otherwise null. */
  meetingUrl: string | null
  /** The owner's plan ended: hidden from everyone else (the host and ticket holders still see it). */
  hiddenForPlan: boolean
  actions: {
    /** Free registration is open and the member can take a seat. */
    canAttend: boolean
    /** The member has a free seat they can give up. */
    canWithdraw: boolean
    /** A paid in-person ticket is on sale: send the member to `webUrl`. */
    buyOnWebsite: boolean
    /** A paid online or hybrid ticket is on sale but not in the app: show TICKETS_NOT_IN_APP, no link. */
    ticketsUnavailable: boolean
  }
}

type Repository = Pick<typeof calendarEventRepository,
  'listDiscoverEvents' | 'listPastEvents' | 'listMyEvents' | 'listMyPastEvents' | 'listHostedEvents' | 'getEvent' | 'attendEvent' | 'withdrawAttendance'>

export type MobileEventsDependencies = {
  repository: Repository
  /** The website's "For you" list (features/ranking/suggestions.ts getEventsForYouFor): null when switched off. */
  eventsForYouFor: (user: AwsVerifiedUser) => Promise<CalendarEvent[] | null>
  /** The access check behind the website's Attend button (userCan(id, 'event.attend')). */
  canAttend: (profileId: string) => Promise<boolean>
  /** Absolute URL of a path on the website. */
  webUrl: (path: string) => string
}

const NOT_FOUND = 'This event is no longer available.'
/** My Activities › Events shows this many hosted events (app/(app)/activities/page.tsx). */
export const HOSTED_EVENTS_SHOWN = 6
/** The website's words (features/events/calendar-actions.ts safeError), with the payment step pointing at the website. */
const CONFLICTS: Record<string, string> = {
  event_host_cannot_attend: 'Hosts are already part of their own event.',
  event_not_open: 'Registration is not open for this event.',
  event_full: 'This event has reached its attendee capacity.',
  event_paid_registration: 'Paid registrations can\'t be withdrawn here. Contact the organiser — refunds are handled by the Sea N Shore team.',
}
const PAID_EVENT = 'This is a paid event. Buy your ticket on the Sea N Shore website.'
export const TICKETS_NOT_IN_APP = 'Tickets for this event aren\'t available in the app.'

/** Paid online and hybrid events never send the member to the website; only in-person tickets are bought there. */
function ticketsOnWebsite(event: Pick<CalendarEvent, 'pricing' | 'format'>) {
  return event.pricing === 'paid' && event.format === 'in_person'
}

const eventId = z.string().uuid()

function pick<T extends string>(values: readonly T[], value: string | null): T | undefined {
  return values.find((item) => item === value)
}

function registration(event: CalendarEvent): MobileEventRegistration {
  const seatsLeft = event.capacity === null ? null : Math.max(event.capacity - event.attendeeCount, 0)
  if (event.isPast) return 'ended'
  if (event.status !== 'published') return 'closed'
  if (seatsLeft === 0 && !event.viewerIsAttending) return 'full'
  return event.registrationOpen || event.viewerIsAttending ? 'open' : 'closed'
}

function errorCode(error: unknown) {
  return error instanceof Error ? error.message : ''
}

/** One event as the app's lists show it (also an organisation's Events tab: organization-pages.ts). */
export function mobileEventFrom(event: CalendarEvent, webUrl: (path: string) => string): MobileEvent {
  return {
    id: event.id,
    title: event.title,
    summary: event.summary,
    category: event.category,
    eventType: event.eventType,
    format: event.format,
    status: event.status,
    startAt: event.startAt,
    endAt: event.endAt,
    timezone: event.timezone,
    location: { name: event.locationName, address: event.locationAddress, city: event.city, country: event.country },
    bannerUrl: event.bannerUrl,
    publisher: { type: event.publisherType, name: event.publisherName, slug: event.publisherSlug, verified: event.publisherVerified },
    pricing: event.pricing,
    priceLabel: eventPriceLabel(event),
    capacity: event.capacity,
    attendeeCount: event.attendeeCount,
    seatsLeft: event.capacity === null ? null : Math.max(event.capacity - event.attendeeCount, 0),
    registration: registration(event),
    viewer: { attending: event.viewerIsAttending, paid: event.viewerHasPaid, host: event.viewerIsHost },
    // Paid online and hybrid events never point at the website (#855); in-person and free events keep the link.
    webUrl: event.pricing === 'paid' && !ticketsOnWebsite(event) ? '' : webUrl(`/events/${event.id}`),
  }
}

export function createMobileEvents(deps: MobileEventsDependencies) {
  function toMobileEvent(event: CalendarEvent): MobileEvent {
    return mobileEventFrom(event, deps.webUrl)
  }

  function toMobileEventDetail(event: CalendarEvent): MobileEventDetail {
    const base = toMobileEvent(event)
    const live = !event.isPast && event.status === 'published'
    const canRegister = !event.viewerIsHost && !event.isPast && event.status !== 'cancelled' && base.registration === 'open' && !event.viewerIsAttending
    return {
      ...base,
      description: event.description,
      topics: event.topics,
      agenda: event.agenda,
      speakers: event.speakers,
      speakerDetails: event.speakerDetails,
      registrationClosesAt: event.registrationClosesAt,
      meetingUrl: live ? event.meetingUrl : null,
      hiddenForPlan: event.hiddenForPlan ?? false,
      actions: {
        canAttend: canRegister && event.pricing !== 'paid',
        canWithdraw: event.viewerIsAttending && !event.viewerHasPaid && !event.isPast,
        buyOnWebsite: canRegister && ticketsOnWebsite(event),
        ticketsUnavailable: canRegister && event.pricing === 'paid' && !ticketsOnWebsite(event),
      },
    }
  }

  async function detailFor(user: AwsVerifiedUser, id: string) {
    const event = await deps.repository.getEvent(id, user.id)
    return event ? toMobileEventDetail(event) : null
  }

  return {
    /** GET /api/mobile/v1/events */
    async list(user: AwsVerifiedUser, request: Request) {
      const params = new URL(request.url).searchParams
      const view = params.get('view')
      const filters: CalendarEventFilters = {
        search: (params.get('q') ?? '').trim().slice(0, 160),
        category: pick(CALENDAR_EVENT_CATEGORIES, params.get('category')),
        eventType: pick(CALENDAR_EVENT_TYPES, params.get('eventType')),
        format: pick(CALENDAR_EVENT_FORMATS, params.get('format')),
      }
      if (view === 'for-you') {
        const events = await deps.eventsForYouFor(user).catch(() => null)
        return mobileJson({ view: 'for-you', available: events !== null, events: (events ?? []).map(toMobileEvent) })
      }
      if (view === 'past') {
        const events = await deps.repository.listPastEvents(user.id, filters)
        return mobileJson({ view: 'past', events: events.map(toMobileEvent) })
      }
      const events = await deps.repository.listDiscoverEvents(user.id, filters)
      return mobileJson({ view: 'upcoming', events: events.map(toMobileEvent) })
    },

    /** GET /api/mobile/v1/events/my */
    async mine(user: AwsVerifiedUser) {
      const [upcoming, past, hosted] = await Promise.all([
        deps.repository.listMyEvents(user.id),
        deps.repository.listMyPastEvents(user.id),
        deps.repository.listHostedEvents(user.id),
      ])
      return mobileJson({
        upcoming: upcoming.map(toMobileEvent),
        past: past.map(toMobileEvent),
        hosting: hosted.slice(0, HOSTED_EVENTS_SHOWN).map(toMobileEvent),
      })
    },

    /** GET /api/mobile/v1/events/:id */
    async detail(user: AwsVerifiedUser, id: string) {
      if (!eventId.safeParse(id).success) return mobileError(404, 'not_found', NOT_FOUND)
      const event = await detailFor(user, id)
      return event ? mobileJson({ event }) : mobileError(404, 'not_found', NOT_FOUND)
    },

    /** POST /api/mobile/v1/events/:id/attend */
    async attend(user: AwsVerifiedUser, id: string) {
      if (!eventId.safeParse(id).success) return mobileError(404, 'not_found', NOT_FOUND)
      if (!await deps.canAttend(user.id)) return mobileError(403, 'not_permitted', 'Your account cannot attend events right now.')
      try {
        await deps.repository.attendEvent(user.id, id)
      } catch (error) {
        const code = errorCode(error)
        if (code === 'event_not_found') return mobileError(404, 'not_found', NOT_FOUND)
        if (code === 'event_requires_payment') {
          const event = await deps.repository.getEvent(id, user.id).catch(() => null)
          // Only an in-person ticket points at the website; anything else (or an unreadable event) gets no link.
          if (!event || !ticketsOnWebsite(event)) return mobileError(409, 'conflict', TICKETS_NOT_IN_APP)
          return mobileJson({ error: { code: 'payment_required', message: PAID_EVENT, webUrl: deps.webUrl(`/events/${id}`) } }, { status: 409 })
        }
        const message = CONFLICTS[code]
        if (message) return mobileError(409, 'conflict', message)
        throw error
      }
      const event = await detailFor(user, id)
      return event ? mobileJson({ event }) : mobileError(404, 'not_found', NOT_FOUND)
    },

    /** POST /api/mobile/v1/events/:id/withdraw */
    async withdraw(user: AwsVerifiedUser, id: string) {
      if (!eventId.safeParse(id).success) return mobileError(404, 'not_found', NOT_FOUND)
      try {
        await deps.repository.withdrawAttendance(user.id, id)
      } catch (error) {
        const message = CONFLICTS[errorCode(error)]
        if (message) return mobileError(409, 'conflict', message)
        throw error
      }
      // The event can disappear for a member who no longer holds a seat (a host's plan ended).
      return mobileJson({ event: await detailFor(user, id) })
    },
  }
}
