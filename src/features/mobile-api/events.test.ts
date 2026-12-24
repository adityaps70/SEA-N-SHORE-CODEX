import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { CalendarEvent } from '@/features/events/calendar-types'
import { createMobileEvents, mobileEventFrom } from './events'

const member: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'member@example.org' }
const EVENT_ID = '00000000-0000-4000-8000-0000000000e1'

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: EVENT_ID, title: 'Ballast water webinar', summary: 'One hour.', description: 'Details.', category: 'technical', eventType: 'webinar',
    format: 'online', status: 'published', startAt: '2027-01-10T10:00:00.000Z', endAt: '2027-01-10T11:00:00.000Z', timezone: 'Asia/Kolkata',
    locationName: null, locationAddress: null, city: null, country: null, meetingUrl: null, topics: ['ballast'], agenda: [], speakers: [],
    speakerDetails: [], capacity: 50, bannerUrl: null, registrationMode: 'open', registrationClosesAt: null, pricing: 'free', priceMinor: null,
    currency: null, hostUserId: 'host', hostName: 'Placeholder Host', hostSlug: 'placeholder.host', publisherType: 'personal', companyId: null,
    publisherName: 'Placeholder Host', publisherSlug: 'placeholder.host', publisherVerified: false, bannerStoragePath: null, attendeeCount: 10,
    viewerIsAttending: false, viewerHasPaid: false, viewerIsHost: false, registrationOpen: true, isPast: false,
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  } as CalendarEvent
}

function setup(options: { found?: CalendarEvent | null; canAttend?: boolean; attend?: () => Promise<void>; withdraw?: () => Promise<void>; forYou?: CalendarEvent[] | null } = {}) {
  const deps = {
    repository: {
      listDiscoverEvents: vi.fn(async () => [event()]),
      listPastEvents: vi.fn(async () => [event({ isPast: true })]),
      listMyEvents: vi.fn(async () => [event({ viewerIsAttending: true })]),
      listMyPastEvents: vi.fn(async () => []),
      listHostedEvents: vi.fn(async (): Promise<CalendarEvent[]> => []),
      getEvent: vi.fn(async () => options.found === undefined ? event() : options.found),
      attendEvent: vi.fn(options.attend ?? (async () => undefined)),
      withdrawAttendance: vi.fn(options.withdraw ?? (async () => undefined)),
    },
    eventsForYouFor: vi.fn(async () => options.forYou === undefined ? [event()] : options.forYou),
    canAttend: vi.fn(async () => options.canAttend ?? true),
    webUrl: (path: string) => `https://seanshore.example${path}`,
  }
  return { deps, api: createMobileEvents(deps as never) }
}

const get = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`)
type Body = Record<string, unknown> & { event?: Record<string, unknown> | null; events?: Array<Record<string, unknown>>; error?: Record<string, unknown> }
const read = async (response: Response) => ({ status: response.status, body: await response.json() as Body })
const failing = (code: string) => async () => { throw new Error(code) }

describe('mobile events lists', () => {
  it('lists upcoming events with the website’s filters, ignoring unknown values', async () => {
    const { api, deps } = setup()
    const { status, body } = await read(await api.list(member, get('events?q=%20ballast%20&category=technical&eventType=party&format=online')))
    expect(status).toBe(200)
    expect(body.view).toBe('upcoming')
    expect(deps.repository.listDiscoverEvents).toHaveBeenCalledWith(member.id, { search: 'ballast', category: 'technical', eventType: undefined, format: 'online' })
    expect(body.events?.[0]).toEqual({
      id: EVENT_ID, title: 'Ballast water webinar', summary: 'One hour.', category: 'technical', eventType: 'webinar', format: 'online',
      status: 'published', startAt: '2027-01-10T10:00:00.000Z', endAt: '2027-01-10T11:00:00.000Z', timezone: 'Asia/Kolkata',
      location: { name: null, address: null, city: null, country: null }, bannerUrl: null,
      publisher: { type: 'personal', name: 'Placeholder Host', slug: 'placeholder.host', verified: false },
      pricing: 'free', priceLabel: 'Free', capacity: 50, attendeeCount: 10, seatsLeft: 40, registration: 'open',
      viewer: { attending: false, paid: false, host: false }, webUrl: `https://seanshore.example/events/${EVENT_ID}`,
    })
  })

  it('lists past events and the For you tab, saying when For you is off', async () => {
    const { api, deps } = setup()
    expect((await read(await api.list(member, get('events?view=past')))).body.events?.[0]?.registration).toBe('ended')
    expect(deps.repository.listPastEvents).toHaveBeenCalled()
    expect((await read(await api.list(member, get('events?view=for-you')))).body).toMatchObject({ view: 'for-you', available: true })
    expect(deps.eventsForYouFor).toHaveBeenCalledWith(member)
    const off = setup({ forYou: null })
    expect((await read(await off.api.list(member, get('events?view=for-you')))).body).toEqual({ view: 'for-you', available: false, events: [] })
  })

  it('lists the member’s own upcoming and past events', async () => {
    const { api, deps } = setup()
    const { body } = await read(await api.mine(member))
    expect(deps.repository.listMyEvents).toHaveBeenCalledWith(member.id)
    expect(deps.repository.listMyPastEvents).toHaveBeenCalledWith(member.id)
    expect((body.upcoming as Array<{ viewer: unknown }>)[0]!.viewer).toEqual({ attending: true, paid: false, host: false })
    expect(body.past).toEqual([])
  })

  it('adds the first 6 events the member hosts, in the website’s order, drafts and cancelled ones included (D1)', async () => {
    const { api, deps } = setup()
    const hosted = Array.from({ length: 8 }, (_, n) => event({
      id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`,
      viewerIsHost: true,
      status: n === 0 ? 'draft' : n === 1 ? 'cancelled' : 'published',
    } as Partial<CalendarEvent>))
    deps.repository.listHostedEvents.mockResolvedValue(hosted)
    const { body } = await read(await api.mine(member))
    expect(deps.repository.listHostedEvents).toHaveBeenCalledWith(member.id)
    const hosting = body.hosting as Array<{ id: string; status: string; registration: string; viewer: { host: boolean } }>
    expect(hosting.map((entry) => entry.id)).toEqual(hosted.slice(0, 6).map((entry) => entry.id))
    expect(hosting.slice(0, 2).map((entry) => [entry.status, entry.registration])).toEqual([['draft', 'closed'], ['cancelled', 'closed']])
    expect(hosting[2]!.viewer.host).toBe(true)
  })

  it('keeps every field old builds read on /events/my, and only adds `hosting`', async () => {
    const { api } = setup()
    const { body } = await read(await api.mine(member))
    expect(Object.keys(body).sort()).toEqual(['hosting', 'past', 'upcoming'])
    expect(body.hosting).toEqual([])
    expect(body.past).toEqual([])
    expect(body.upcoming).toEqual([{
      id: EVENT_ID, title: 'Ballast water webinar', summary: 'One hour.', category: 'technical', eventType: 'webinar', format: 'online',
      status: 'published', startAt: '2027-01-10T10:00:00.000Z', endAt: '2027-01-10T11:00:00.000Z', timezone: 'Asia/Kolkata',
      location: { name: null, address: null, city: null, country: null }, bannerUrl: null,
      publisher: { type: 'personal', name: 'Placeholder Host', slug: 'placeholder.host', verified: false },
      pricing: 'free', priceLabel: 'Free', capacity: 50, attendeeCount: 10, seatsLeft: 40, registration: 'open',
      viewer: { attending: true, paid: false, host: false }, webUrl: `https://seanshore.example/events/${EVENT_ID}`,
    }])
  })

  it('shows the website’s registration badge', async () => {
    const { api, deps } = setup()
    deps.repository.listDiscoverEvents.mockResolvedValue([
      event({ attendeeCount: 50 }),
      event({ attendeeCount: 50, viewerIsAttending: true }),
      event({ registrationOpen: false }),
      event({ status: 'cancelled' }),
      event({ capacity: null, attendeeCount: 900 }),
    ])
    const { body } = await read(await api.list(member, get('events')))
    expect(body.events?.map((item) => item.registration)).toEqual(['full', 'open', 'closed', 'closed', 'open'])
  })
})

describe('mobile event detail', () => {
  it('gives the joining link only for a live published event (the repository already keeps it to hosts and attendees)', async () => {
    const live = setup({ found: event({ meetingUrl: 'https://meet.example/x', viewerIsAttending: true }) })
    expect((await read(await live.api.detail(member, EVENT_ID))).body.event).toMatchObject({ meetingUrl: 'https://meet.example/x', actions: { canAttend: false, canWithdraw: true, buyOnWebsite: false } })
    const ended = setup({ found: event({ meetingUrl: 'https://meet.example/x', isPast: true }) })
    expect((await read(await ended.api.detail(member, EVENT_ID))).body.event?.meetingUrl).toBeNull()
  })

  it('points a paid in-person event at the website and never offers a free seat for it', async () => {
    const { api } = setup({ found: event({ format: 'in_person', pricing: 'paid', priceMinor: 49900, currency: 'INR' }) })
    const detail = (await read(await api.detail(member, EVENT_ID))).body.event
    expect(detail).toMatchObject({ pricing: 'paid', actions: { canAttend: false, canWithdraw: false, buyOnWebsite: true, ticketsUnavailable: false }, webUrl: `https://seanshore.example/events/${EVENT_ID}` })
    expect(detail?.priceLabel).not.toBe('Free')
  })

  it('never points a paid online or hybrid event at the website, but still says it is paid', async () => {
    for (const format of ['online', 'hybrid'] as const) {
      const { api } = setup({ found: event({ format, pricing: 'paid', priceMinor: 49900, currency: 'INR' }) })
      const detail = (await read(await api.detail(member, EVENT_ID))).body.event
      expect(detail).toMatchObject({ pricing: 'paid', webUrl: '', actions: { canAttend: false, canWithdraw: false, buyOnWebsite: false, ticketsUnavailable: true } })
      expect(detail?.priceLabel).not.toBe('Free')
      expect(JSON.stringify(detail)).not.toContain('seanshore.example/events')
    }
    const list = setup()
    list.deps.repository.listDiscoverEvents.mockResolvedValueOnce([event({ format: 'hybrid', pricing: 'paid' }), event({ format: 'in_person', pricing: 'paid' }), event({ format: 'online' })])
    const events = (await read(await list.api.list(member, get('events')))).body.events ?? []
    expect(events.map((item) => item.webUrl)).toEqual(['', `https://seanshore.example/events/${EVENT_ID}`, `https://seanshore.example/events/${EVENT_ID}`])
  })

  it('gives a member who already holds a paid online ticket the joining link', async () => {
    const { api } = setup({ found: event({ format: 'online', pricing: 'paid', viewerIsAttending: true, viewerHasPaid: true, meetingUrl: 'https://meet.example/paid' }) })
    expect((await read(await api.detail(member, EVENT_ID))).body.event).toMatchObject({
      meetingUrl: 'https://meet.example/paid', viewer: { attending: true, paid: true }, webUrl: '',
      actions: { canAttend: false, canWithdraw: false, buyOnWebsite: false, ticketsUnavailable: false },
    })
  })

  it('keeps a paid seat on the website', async () => {
    const { api } = setup({ found: event({ format: 'in_person', pricing: 'paid', viewerIsAttending: true, viewerHasPaid: true }) })
    expect((await read(await api.detail(member, EVENT_ID))).body.event).toMatchObject({ actions: { canAttend: false, canWithdraw: false, buyOnWebsite: false } })
  })

  it('offers hosts nothing to join', async () => {
    const { api } = setup({ found: event({ viewerIsHost: true }) })
    expect((await read(await api.detail(member, EVENT_ID))).body.event).toMatchObject({ actions: { canAttend: false, canWithdraw: false, buyOnWebsite: false } })
  })

  it('answers 404 for an event the member can’t see or a malformed id', async () => {
    expect((await setup({ found: null }).api.detail(member, EVENT_ID)).status).toBe(404)
    const bad = setup()
    expect((await bad.api.detail(member, 'not-an-id')).status).toBe(404)
    expect(bad.deps.repository.getEvent).not.toHaveBeenCalled()
  })
})

describe('mobile event attend and withdraw', () => {
  it('takes a free seat and returns the event as it now is', async () => {
    const { api, deps } = setup({ found: event({ viewerIsAttending: true, attendeeCount: 11 }) })
    const { status, body } = await read(await api.attend(member, EVENT_ID))
    expect(status).toBe(200)
    expect(deps.canAttend).toHaveBeenCalledWith(member.id)
    expect(deps.repository.attendEvent).toHaveBeenCalledWith(member.id, EVENT_ID)
    expect(body.event).toMatchObject({ viewer: { attending: true }, attendeeCount: 11 })
  })

  it('refuses an account that can’t attend events with 403, before touching the event', async () => {
    const { api, deps } = setup({ canAttend: false })
    const { status, body } = await read(await api.attend(member, EVENT_ID))
    expect(status).toBe(403)
    expect(body.error).toEqual({ code: 'not_permitted', message: 'Your account cannot attend events right now.' })
    expect(deps.repository.attendEvent).not.toHaveBeenCalled()
  })

  it('sends a paid in-person event to the website with 409 payment_required and takes no payment', async () => {
    const { api } = setup({ found: event({ format: 'in_person', pricing: 'paid' }), attend: failing('event_requires_payment') })
    const { status, body } = await read(await api.attend(member, EVENT_ID))
    expect(status).toBe(409)
    expect(body.error).toEqual({ code: 'payment_required', message: 'This is a paid event. Buy your ticket on the Sea N Shore website.', webUrl: `https://seanshore.example/events/${EVENT_ID}` })
  })

  it('answers a paid online or hybrid event with 409 conflict and no link, and an unreadable event the same way', async () => {
    for (const found of [event({ format: 'online', pricing: 'paid' }), event({ format: 'hybrid', pricing: 'paid' }), null]) {
      const { api } = setup({ found, attend: failing('event_requires_payment') })
      const { status, body } = await read(await api.attend(member, EVENT_ID))
      expect(status).toBe(409)
      expect(body.error).toEqual({ code: 'conflict', message: 'Tickets for this event aren\'t available in the app.' })
    }
  })

  it('answers closed, full and host with the website’s words (409), and a missing event with 404', async () => {
    for (const [code, message] of [
      ['event_not_open', 'Registration is not open for this event.'],
      ['event_full', 'This event has reached its attendee capacity.'],
      ['event_host_cannot_attend', 'Hosts are already part of their own event.'],
    ] as const) {
      const { status, body } = await read(await setup({ attend: failing(code) }).api.attend(member, EVENT_ID))
      expect(status).toBe(409)
      expect(body.error).toEqual({ code: 'conflict', message })
    }
    expect((await setup({ attend: failing('event_not_found') }).api.attend(member, EVENT_ID)).status).toBe(404)
    await expect(setup({ attend: failing('db down') }).api.attend(member, EVENT_ID)).rejects.toThrow('db down')
  })

  it('gives up a free seat; a paid seat stays, with the website’s words', async () => {
    const ok = setup({ found: event() })
    const { status, body } = await read(await ok.api.withdraw(member, EVENT_ID))
    expect(status).toBe(200)
    expect(ok.deps.repository.withdrawAttendance).toHaveBeenCalledWith(member.id, EVENT_ID)
    expect(body.event).toMatchObject({ viewer: { attending: false } })
    const paid = await read(await setup({ withdraw: failing('event_paid_registration') }).api.withdraw(member, EVENT_ID))
    expect(paid.status).toBe(409)
    expect(paid.body.error?.message).toMatch(/^Paid registrations can't be withdrawn here\./)
  })

  it('answers null when the event is no longer visible after withdrawing, and 404 for a malformed id', async () => {
    expect((await read(await setup({ found: null }).api.withdraw(member, EVENT_ID))).body).toEqual({ event: null })
    expect((await setup().api.withdraw(member, 'x')).status).toBe(404)
    expect((await setup().api.attend(member, 'x')).status).toBe(404)
  })
})

describe('mobileEventFrom (lists, organisation Events tab, hosting)', () => {
  it('drops the website link for paid online and hybrid events only', () => {
    const web = (path: string) => `https://seanshore.example${path}`
    expect(mobileEventFrom(event({ format: 'online', pricing: 'paid' }), web).webUrl).toBe('')
    expect(mobileEventFrom(event({ format: 'hybrid', pricing: 'paid' }), web).webUrl).toBe('')
    expect(mobileEventFrom(event({ format: 'in_person', pricing: 'paid' }), web).webUrl).toBe(`https://seanshore.example/events/${EVENT_ID}`)
    expect(mobileEventFrom(event({ format: 'online' }), web).webUrl).toBe(`https://seanshore.example/events/${EVENT_ID}`)
  })
})
