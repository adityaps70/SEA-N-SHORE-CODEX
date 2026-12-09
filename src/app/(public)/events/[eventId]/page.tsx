import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getVerifiedUser } from '@/features/auth/queries'
import { calendarEventRepository } from '@/features/events/calendar-repository'
import { eventMetadata, isEventId } from '@/features/events/event-seo'
import { PublicEventPage } from './public-page'
import { SignedInEventPage, signedInEventMetadata } from './signed-in-page'

/**
 * SEO round 1 (6): /events/<id> opens for everyone. A signed-in member gets the full page (registration,
 * payment, attendance and, for hosts and attendees, the joining link), exactly as before; a visitor gets the
 * read-only public page. The list, edit, registrations, calendar, create, hosting and my-events pages stay
 * in the signed-in (app) group, and the proxy lets visitors reach only /events/<uuid> (cognito-proxy.ts).
 */
type PageProps = { params: Promise<{ eventId: string }> }

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const viewer = await getVerifiedUser().catch(() => null)
  if (viewer) return signedInEventMetadata({ params })
  const { eventId } = await params
  if (!isEventId(eventId)) return { title: 'Event not found' }
  const event = await calendarEventRepository.getPublicEvent(eventId).catch(() => null)
  // A visitor never learns the title of a draft or a hidden event (the page is not found).
  if (!event) return { title: 'Event not found' }
  return eventMetadata(event)
}

export default async function EventPage({ params }: PageProps) {
  const viewer = await getVerifiedUser()
  // Server components without hooks: rendered here so each variant's data load (and not-found) runs in this request.
  if (viewer) return await SignedInEventPage({ params })
  const { eventId } = await params
  if (!isEventId(eventId)) notFound()
  return await PublicEventPage({ params })
}
