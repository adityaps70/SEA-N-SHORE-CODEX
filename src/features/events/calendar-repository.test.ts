import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  query: vi.fn(),
  txQuery: vi.fn(),
}))

vi.mock('@/lib/db/client', () => ({
  query: db.query,
  withTransaction: async (callback: (client: { query: typeof db.txQuery }) => unknown) => callback({ query: db.txQuery }),
}))

import { calendarEventRepository } from './calendar-repository'

const viewerId = '11111111-1111-4111-8111-111111111111'
const eventId = '22222222-2222-4222-8222-222222222222'
const hostId = '33333333-3333-4333-8333-333333333333'
const companyId = '44444444-4444-4444-8444-444444444444'

const row = {
  id: eventId,
  host_user_id: hostId,
  host_name: 'Capt. Host',
  host_slug: 'capt-host',
  title: 'SIRE 2.0 Masterclass',
  summary: 'Practical readiness session',
  description: 'Detailed session',
  category: 'training',
  event_type: 'masterclass',
  format: 'hybrid',
  status: 'published',
  start_at: '2026-10-10T03:30:00.000Z',
  end_at: '2026-10-10T06:30:00.000Z',
  timezone: 'Asia/Kolkata',
  location_name: 'Maritime Centre',
  location_address: 'Harbour Road',
  city: 'Mumbai',
  country: 'India',
  meeting_url: null,
  topics: ['SIRE 2.0'],
  agenda: ['Welcome', 'Readiness'],
  speakers: ['Capt. Speaker'],
  speaker_details: [{ name: 'Capt. Speaker', title: 'Master Mariner', organization: 'Sea N Shore' }],
  capacity: 50,
  banner_url: null,
  registration_mode: 'open',
  registration_closes_at: '2026-10-10T02:30:00.000Z',
  attendee_count: '4',
  viewer_is_attending: false,
  viewer_is_host: false,
  registration_open: true,
  is_past: false,
  created_at: '2026-09-12T10:00:00.000Z',
  updated_at: '2026-09-12T10:00:00.000Z',
}

beforeEach(() => {
  db.query.mockReset()
  db.txQuery.mockReset()
})

describe('calendar event repository', () => {
  it('maps event rows and applies discovery filters', async () => {
    db.query.mockResolvedValue([row])
    const result = await calendarEventRepository.listDiscoverEvents(viewerId, {
      search: 'SIRE', category: 'training', eventType: 'masterclass', format: 'hybrid', location: 'Mumbai',
    })
    expect(result[0]).toMatchObject({ id: eventId, category: 'training', eventType: 'masterclass', city: 'Mumbai', attendeeCount: 4, registrationOpen: true, isPast: false })
    expect(result[0]?.agenda).toEqual(['Welcome', 'Readiness'])
    expect(result[0]?.speakerDetails[0]?.organization).toBe('Sea N Shore')
    expect(db.query.mock.calls[0]?.[1]).toEqual([viewerId, 'SIRE', 'training', 'masterclass', 'hybrid', 'Mumbai'])
  })

  it('matches one search text against title, topic, host and place for upcoming and past events', async () => {
    db.query.mockResolvedValue([])
    await calendarEventRepository.listDiscoverEvents(viewerId, { search: 'Rotterdam' })
    await calendarEventRepository.listPastEvents(viewerId, { search: 'Rotterdam' })
    expect(db.query).toHaveBeenCalledTimes(2)
    for (const call of db.query.mock.calls) {
      const sql = String(call[0])
      for (const column of ['e.title ilike', 'e.summary', 'e.description', 'unnest(e.topics)', 'p.full_name ilike', 'c.name', 'e.location_name', 'e.location_address', 'e.city', 'e.country']) {
        expect(sql).toContain(column)
      }
      expect(sql).toContain("p.full_name ilike ('%' || $2::text || '%')")
      expect(sql).toContain("coalesce(e.city, '') ilike ('%' || $2::text || '%')")
      expect(call[1]).toEqual([viewerId, 'Rotterdam', '', '', '', ''])
    }
  })

  it('queries attending and hosting views using the authenticated user id', async () => {
    db.query.mockResolvedValue([])
    await calendarEventRepository.listMyEvents(viewerId)
    await calendarEventRepository.listMyPastEvents(viewerId)
    await calendarEventRepository.listHostedEvents(viewerId)
    expect(String(db.query.mock.calls[0]?.[0])).toContain('event_attendees')
    expect(String(db.query.mock.calls[1]?.[0])).toContain('e.end_at <= now()')
    expect(String(db.query.mock.calls[2]?.[0])).toContain('e.host_user_id = $1::uuid')
  })

  it('enforces organizer authorization on edit and cancel', async () => {
    db.query.mockResolvedValue([])
    const input = {
      title: 'Event', summary: 'Summary', description: '', category: 'community' as const, eventType: 'community' as const,
      format: 'online' as const, status: 'draft' as const, startAt: '2026-10-10T09:00:00.000Z', endAt: '2026-10-10T10:00:00.000Z',
      timezone: 'UTC', locationName: null, locationAddress: null, city: null, country: null, meetingUrl: 'https://example.com',
      topics: [], agenda: [], speakers: [], speakerDetails: [], capacity: null, bannerUrl: null, registrationMode: 'open' as const, registrationClosesAt: null, pricing: 'free' as const, priceMinor: null, currency: null,
    }
    await expect(calendarEventRepository.updateEvent(viewerId, eventId, input)).rejects.toThrow('event_forbidden')
    await expect(calendarEventRepository.cancelEvent(viewerId, eventId)).rejects.toThrow('event_forbidden')
  })

  it('keeps plan-lapsed and removed events out of listings but lets hosts and ticket holders open them', async () => {
    db.query.mockResolvedValue([])
    await calendarEventRepository.listDiscoverEvents(viewerId, '')
    await calendarEventRepository.listPastEvents(viewerId, '')
    await calendarEventRepository.listOrganizationEvents(viewerId, companyId)
    await calendarEventRepository.getEvent(eventId, viewerId)
    await calendarEventRepository.listMyEvents(viewerId)
    const [discover, past, organization, detail, mine] = db.query.mock.calls.map((call) => String(call[0]).replace(/\s+/g, ' '))
    const whereOf = (sql: string) => sql.split('left join public.companies c on c.id = e.company_id')[1] ?? ''
    for (const sql of [discover, past, organization]) {
      const where = whereOf(sql)
      expect(where).toContain('e.removed_at is null and')
      expect(where).toContain('e.hidden_for_plan_at is null')
    }
    expect(detail).toContain('holder_ea.user_id = $1::uuid')
    // Round H (H2): cancelled events are not in the public archive.
    expect(whereOf(past)).toContain("e.status = 'published'")
    expect(whereOf(past)).not.toContain('cancelled')
    // Ticket holders' own list is not filtered.
    expect(whereOf(mine)).not.toContain('removed_at')
    db.query.mockReset()
  })

  it('keeps cancelled events out of every public list: Discover, the archive and organization pages (round H, H7)', async () => {
    db.query.mockResolvedValue([])
    await calendarEventRepository.listDiscoverEvents(viewerId, '')
    await calendarEventRepository.listPastEvents(viewerId, '')
    await calendarEventRepository.listOrganizationEvents(viewerId, companyId)
    const lists = db.query.mock.calls.map((call) => String(call[0]).replace(/\s+/g, ' '))
    expect(lists).toHaveLength(3)
    for (const sql of lists) {
      const where = sql.split('left join public.companies c on c.id = e.company_id')[1] ?? ''
      // Only published events are listed, so a cancelled (or draft) event never appears.
      expect(where).toMatch(/where (e\.company_id = \$2::uuid and )?e\.status = 'published'/)
    }
    db.query.mockReset()
  })

  it('refuses new free registrations for an event whose host’s plan ended', async () => {
    db.txQuery.mockResolvedValueOnce({ rows: [{ id: eventId, host_user_id: hostId, status: 'published', end_at: '2099-01-01T00:00:00.000Z', capacity: null, registration_mode: 'open', registration_closes_at: null, plan_visible: false }] })
    await expect(calendarEventRepository.attendEvent(viewerId, eventId)).rejects.toThrow('event_not_open')
    expect(db.txQuery).toHaveBeenCalledTimes(1)
  })

  it('makes duplicate attendance idempotent', async () => {
    db.txQuery
      .mockResolvedValueOnce({ rows: [{ id: eventId, host_user_id: hostId, status: 'published', end_at: '2099-01-01T00:00:00.000Z', capacity: 1, registration_mode: 'open', registration_closes_at: null }] })
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] })
    await expect(calendarEventRepository.attendEvent(viewerId, eventId)).resolves.toBeUndefined()
    expect(db.txQuery).toHaveBeenCalledTimes(2)
  })

  it('rejects new attendance when capacity is full', async () => {
    db.txQuery
      .mockResolvedValueOnce({ rows: [{ id: eventId, host_user_id: hostId, status: 'published', end_at: '2099-01-01T00:00:00.000Z', capacity: 1, registration_mode: 'open', registration_closes_at: null }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ count: '1' }] })
    await expect(calendarEventRepository.attendEvent(viewerId, eventId)).rejects.toThrow('event_full')
  })

  it('registers once when capacity is available and withdrawal is idempotent', async () => {
    db.txQuery
      .mockResolvedValueOnce({ rows: [{ id: eventId, host_user_id: hostId, status: 'published', end_at: '2099-01-01T00:00:00.000Z', capacity: 2, registration_mode: 'open', registration_closes_at: null }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ count: '1' }] })
      .mockResolvedValueOnce({ rows: [] })
    await calendarEventRepository.attendEvent(viewerId, eventId)
    expect(String(db.txQuery.mock.calls[3]?.[0])).toContain('on conflict (event_id, user_id) do nothing')

    db.query.mockResolvedValue([])
    await expect(calendarEventRepository.withdrawAttendance(viewerId, eventId)).resolves.toBeUndefined()
    expect(String(db.query.mock.calls[0]?.[0])).toContain('delete from public.event_attendees')
  })

  it('creates an organization event only through an approved event-management membership and stores company_id', async () => {
    const input = {
      publisherType: 'organization' as const,
      companyId,
      title: 'Event',
      summary: 'Summary',
      description: '',
      category: 'community' as const,
      eventType: 'community' as const,
      format: 'online' as const,
      status: 'draft' as const,
      startAt: '2026-10-10T09:00:00.000Z',
      endAt: '2026-10-10T10:00:00.000Z',
      timezone: 'UTC',
      locationName: null,
      locationAddress: null,
      city: null,
      country: null,
      meetingUrl: 'https://example.com',
      topics: [],
      agenda: [],
      speakers: [],
      speakerDetails: [],
      capacity: null,
      bannerUrl: null,
      registrationMode: 'open' as const,
      registrationClosesAt: null,
      pricing: 'free' as const,
      priceMinor: null,
      currency: null,
    }

    db.query
      .mockResolvedValueOnce([{ role: 'event_manager', approved_at: '2026-09-25T00:00:00.000Z' }])
      .mockResolvedValueOnce([{ id: eventId }])

    await expect(calendarEventRepository.createEvent(viewerId, input)).resolves.toBe(eventId)

    expect(String(db.query.mock.calls[0]?.[0])).toContain('public.company_members')
    expect(String(db.query.mock.calls[0]?.[0])).toContain("role::text in ('owner', 'administrator', 'event_manager')")
    expect(db.query.mock.calls[0]?.[1]).toEqual([companyId, viewerId])

    const insertCall = db.query.mock.calls[1]
    expect(String(insertCall?.[0])).toContain('company_id')
    expect(insertCall?.[1]).toContain(companyId)
    expect(insertCall?.[1]).toContain(viewerId)
  })

  it('rejects an organization draft when the actor is not an approved event manager', async () => {
    db.query.mockResolvedValueOnce([])

    await expect(calendarEventRepository.createEvent(viewerId, {
      publisherType: 'organization',
      companyId,
      title: 'Event',
      summary: 'Summary',
      description: '',
      category: 'community',
      eventType: 'community',
      format: 'online',
      status: 'draft',
      startAt: '2026-10-10T09:00:00.000Z',
      endAt: '2026-10-10T10:00:00.000Z',
      timezone: 'UTC',
      locationName: null,
      locationAddress: null,
      city: null,
      country: null,
      meetingUrl: 'https://example.com',
      topics: [],
      agenda: [],
      speakers: [],
      speakerDetails: [],
      capacity: null,
      bannerUrl: null,
      registrationMode: 'open',
      registrationClosesAt: null,
      pricing: 'free',
      priceMinor: null,
      currency: null,
    })).rejects.toThrow('event_forbidden')
  })

  it('includes organization event managers in hosted event visibility and management authorization', async () => {
    db.query.mockResolvedValue([])

    await calendarEventRepository.listHostedEvents(viewerId)
    expect(String(db.query.mock.calls[0]?.[0])).toContain('public.company_members')
    expect(String(db.query.mock.calls[0]?.[0])).toContain('event_manager')

    const input = {
      title: 'Event',
      summary: 'Summary',
      description: '',
      category: 'community' as const,
      eventType: 'community' as const,
      format: 'online' as const,
      status: 'draft' as const,
      startAt: '2026-10-10T09:00:00.000Z',
      endAt: '2026-10-10T10:00:00.000Z',
      timezone: 'UTC',
      locationName: null,
      locationAddress: null,
      city: null,
      country: null,
      meetingUrl: 'https://example.com',
      topics: [],
      agenda: [],
      speakers: [],
      speakerDetails: [],
      capacity: null,
      bannerUrl: null,
      registrationMode: 'open' as const,
      registrationClosesAt: null,
      pricing: 'free' as const,
      priceMinor: null,
      currency: null,
    }

    db.query.mockReset()
    db.query.mockResolvedValueOnce([{ id: eventId }])
    await expect(calendarEventRepository.updateEvent(viewerId, eventId, input)).resolves.toBeUndefined()
    expect(String(db.query.mock.calls[0]?.[0])).toContain('event_manager')
    expect(String(db.query.mock.calls[0]?.[0])).toContain('e.company_id')
  })

  describe('public event page (SEO round 1, 6)', () => {
    it('reads as a signed-out visitor: no viewer, no drafts, listed events only, never the joining link', async () => {
      db.query
        .mockResolvedValueOnce([{ ...row, meeting_url: 'https://meet.example/secret', viewer_is_host: null }])
        .mockResolvedValueOnce([{ allowed: true }])
      const event = await calendarEventRepository.getPublicEvent(eventId)
      const [sql, values] = db.query.mock.calls[0] as [string, unknown[]]
      expect(values).toEqual([null, eventId])
      const where = sql.replace(/\s+/g, ' ').split('left join public.companies c on c.id = e.company_id')[1] ?? ''
      expect(where).toContain("e.status <> 'draft'")
      expect(where).toContain('e.removed_at is null and')
      expect(where).toContain('e.hidden_for_plan_at is null')
      expect(event).toMatchObject({ id: eventId, publisherName: 'Capt. Host', publisherSlug: 'capt-host', hostNamed: true })
      for (const key of ['meetingUrl', 'hostUserId', 'hostName', 'hostSlug', 'viewerIsHost', 'viewerIsAttending', 'viewerHasPaid', 'companyId']) {
        expect(event).not.toHaveProperty(key)
      }
      expect(db.query.mock.calls[1]?.[1]).toEqual([hostId])
    })

    it('leaves a member host unnamed unless they let search engines show their profile', async () => {
      db.query.mockResolvedValueOnce([row]).mockResolvedValueOnce([{ allowed: false }])
      expect(await calendarEventRepository.getPublicEvent(eventId)).toMatchObject({ hostNamed: false, publisherName: null, publisherSlug: null, publisherVerified: false })
      db.query.mockResolvedValueOnce([row]).mockRejectedValueOnce(new Error('down'))
      expect(await calendarEventRepository.getPublicEvent(eventId)).toMatchObject({ hostNamed: false, publisherName: null })
    })

    it('always names an organization host, without a preference read', async () => {
      db.query.mockResolvedValueOnce([{ ...row, company_id: companyId, publisher_name: 'Harbour Line', publisher_slug: 'harbour-line', publisher_verified: true }])
      expect(await calendarEventRepository.getPublicEvent(eventId)).toMatchObject({ hostNamed: true, publisherName: 'Harbour Line', publisherVerified: true })
      expect(db.query).toHaveBeenCalledTimes(1)
    })

    it('is not found for drafts, hidden or missing events', async () => {
      db.query.mockResolvedValueOnce([])
      expect(await calendarEventRepository.getPublicEvent(eventId)).toBeNull()
    })

    it('lists upcoming listed published events for the sitemap', async () => {
      db.query.mockResolvedValueOnce([{ id: eventId, updated_at: new Date('2026-12-01T00:00:00.000Z') }])
      expect(await calendarEventRepository.listPublicEventsForSitemap(10)).toEqual([{ id: eventId, updatedAt: '2026-12-01T00:00:00.000Z' }])
      const [sql, values] = db.query.mock.calls[0] as [string, unknown[]]
      expect(sql).toContain("e.status = 'published'")
      expect(sql).toContain('e.end_at > now()')
      expect(sql).toContain('e.removed_at is null')
      expect(values).toEqual([10])
    })
  })
})
