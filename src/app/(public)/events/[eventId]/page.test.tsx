import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getVerifiedUser: vi.fn(),
  getPublicEvent: vi.fn(),
  signedInPage: vi.fn(),
  signedInMetadata: vi.fn(),
  notFound: vi.fn(() => { throw new Error('NEXT_NOT_FOUND') }),
}))

vi.mock('next/navigation', () => ({ notFound: mocks.notFound }))
vi.mock('@/features/auth/queries', () => ({ getVerifiedUser: mocks.getVerifiedUser }))
vi.mock('@/features/events/calendar-repository', () => ({ calendarEventRepository: { getPublicEvent: mocks.getPublicEvent } }))
vi.mock('./signed-in-page', async (original) => ({
  ...(await original<typeof import('./signed-in-page')>()),
  SignedInEventPage: mocks.signedInPage,
  signedInEventMetadata: mocks.signedInMetadata,
}))

import EventPage, { generateMetadata } from './page'

const eventId = '22222222-2222-4222-8222-222222222222'
const params = Promise.resolve({ eventId })

const publicEvent = {
  id: eventId,
  title: 'SIRE 2.0 inspection readiness workshop',
  summary: 'A hands-on session on CVIQ.',
  description: 'Human, Process and Hardware factors.',
  category: 'training',
  eventType: 'workshop',
  format: 'hybrid',
  status: 'published',
  startAt: '2026-12-20T04:30:00.000Z',
  endAt: '2026-12-20T06:30:00.000Z',
  timezone: 'Asia/Kolkata',
  locationName: 'Beaufort Hall',
  locationAddress: null,
  city: 'Navi Mumbai',
  country: 'India',
  topics: ['CVIQ'],
  agenda: ['Welcome'],
  speakers: [],
  speakerDetails: [{ name: 'Capt. Speaker', title: 'Master Mariner', organization: 'Sea N Shore' }],
  capacity: 50,
  bannerUrl: null,
  registrationMode: 'open',
  registrationClosesAt: null,
  pricing: 'paid',
  priceMinor: 49900,
  currency: 'INR',
  publisherType: 'organization',
  publisherName: 'Harbour Line Shipping',
  publisherSlug: 'harbour-line',
  publisherVerified: true,
  hostNamed: true,
  attendeeCount: 12,
  registrationOpen: true,
  isPast: false,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
}

async function renderVisitorPage(overrides: Partial<typeof publicEvent> = {}) {
  mocks.getPublicEvent.mockResolvedValue({ ...publicEvent, ...overrides })
  const { container } = render(await EventPage({ params }))
  const script = container.querySelector('script[type="application/ld+json"]')
  return { container, jsonLd: JSON.parse(script?.textContent ?? '{}') as Record<string, unknown> }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getVerifiedUser.mockResolvedValue(null)
})
afterEach(cleanup)

describe('event page (SEO round 1, 6)', () => {
  it('gives members the full signed-in page, unchanged', async () => {
    mocks.getVerifiedUser.mockResolvedValue({ id: 'member-1' })
    mocks.signedInPage.mockResolvedValue(<p>Member page</p>)
    mocks.signedInMetadata.mockResolvedValue({ title: 'Member title' })
    render(await EventPage({ params }))
    expect(screen.getByText('Member page')).toBeTruthy()
    expect(await generateMetadata({ params })).toEqual({ title: 'Member title' })
    expect(mocks.getPublicEvent).not.toHaveBeenCalled()
  })

  it('shows visitors a read-only page: what the host published, with sign-in to register', async () => {
    const { container, jsonLd } = await renderVisitorPage()
    expect(screen.getByRole('heading', { level: 1, name: publicEvent.title })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Harbour Line Shipping' }).getAttribute('href')).toBe('/organizations/harbour-line')
    expect(screen.getByText('Human, Process and Hardware factors.')).toBeTruthy()
    expect(screen.getByText('Capt. Speaker')).toBeTruthy()
    const register = screen.getByRole('link', { name: 'Sign in to register' })
    expect(register.getAttribute('href')).toBe(`/auth/sign-in?next=%2Fevents%2F${eventId}`)
    expect(screen.getByRole('link', { name: 'Create a free account' }).getAttribute('href')).toBe(`/auth/sign-up?next=%2Fevents%2F${eventId}`)
    expect(screen.getByText('The joining link is shared with registered attendees.')).toBeTruthy()
    // Never: the joining link, the calendar download, member actions or attendee names.
    expect(screen.queryByText('Join online session')).toBeNull()
    expect(screen.queryByText('Download .ics')).toBeNull()
    expect(screen.queryByText(/attending/)).toBeNull()
    expect(container.innerHTML).not.toContain('/registrations')
    expect(jsonLd).toMatchObject({ '@type': 'Event', name: publicEvent.title, organizer: { '@type': 'Organization', name: 'Harbour Line Shipping' } })
  })

  it('does not name a member host who keeps their profile out of search engines', async () => {
    const { jsonLd } = await renderVisitorPage({ publisherType: 'personal', publisherName: null as unknown as string, publisherSlug: null as unknown as string, publisherVerified: false, hostNamed: false })
    expect(screen.getByText('a Sea N Shore member')).toBeTruthy()
    expect(jsonLd).not.toHaveProperty('organizer')
  })

  it('offers no registration once an event has ended or was cancelled', async () => {
    await renderVisitorPage({ isPast: true, registrationOpen: false })
    expect(within(screen.getByRole('complementary', { name: 'Registration' })).getByText('Event ended')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Sign in to register' })).toBeNull()
    cleanup()
    const { jsonLd } = await renderVisitorPage({ status: 'cancelled', registrationOpen: false })
    expect(screen.getByRole('status').textContent).toContain('This event has been cancelled.')
    expect(screen.queryByRole('link', { name: 'Sign in to register' })).toBeNull()
    expect(jsonLd.eventStatus).toBe('https://schema.org/EventCancelled')
  })

  it('is not found for visitors when the event is a draft, hidden, missing or not an event id', async () => {
    mocks.getPublicEvent.mockResolvedValue(null)
    await expect(EventPage({ params })).rejects.toThrow('NEXT_NOT_FOUND')
    expect(await generateMetadata({ params })).toEqual({ title: 'Event not found' })
    mocks.getPublicEvent.mockClear()
    const bad = Promise.resolve({ eventId: 'not-an-id' })
    await expect(EventPage({ params: bad })).rejects.toThrow('NEXT_NOT_FOUND')
    expect(await generateMetadata({ params: bad })).toEqual({ title: 'Event not found' })
    expect(mocks.getPublicEvent).not.toHaveBeenCalled()
  })

  it('gives search engines a canonical address, and noindex once the event has ended', async () => {
    mocks.getPublicEvent.mockResolvedValue(publicEvent)
    const live = await generateMetadata({ params })
    expect(live.alternates?.canonical).toBe(`/events/${eventId}`)
    expect(live.robots).toBeUndefined()
    mocks.getPublicEvent.mockResolvedValue({ ...publicEvent, isPast: true })
    expect((await generateMetadata({ params })).robots).toEqual({ index: false, follow: true })
  })
})
