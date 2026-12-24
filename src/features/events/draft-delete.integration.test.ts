import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase, type TestQuery } from '@/lib/db/test-database'
import { createEventDraftDeleteRepository, EventDraftDeleteError, type EventDraftDeleteRefusal } from './draft-delete-repository'

/**
 * Deleting a draft event, against the real schema (PGlite with every migration): who may delete, the rules checked
 * under the row lock, what goes with the event and what refuses it. Placeholder data only.
 */
let db: TestDatabase
let hostId: string
let strangerId: string
let attendeeId: string
let eventManagerId: string
let recruiterId: string
let companyId: string

async function profile(name: string) {
  return String((await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), $1) returning id`, [name]))[0]!.id)
}

beforeAll(async () => {
  db = await createTestDatabase()
  await db.query(`alter table public.profiles drop constraint if exists profiles_completed_identity_check`)
  hostId = await profile('Placeholder Host')
  strangerId = await profile('Placeholder Stranger')
  attendeeId = await profile('Placeholder Attendee')
  eventManagerId = await profile('Placeholder Event Manager')
  recruiterId = await profile('Placeholder Recruiter')
  companyId = String((await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ('placeholder-events-org', 'Placeholder Events Org', $1, true) returning id`,
    [hostId],
  ))[0]!.id)
  await db.query(
    `insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'event_manager', now()), ($1, $3, 'recruiter', now())`,
    [companyId, eventManagerId, recruiterId],
  )
}, 120_000)

afterAll(async () => {
  await db?.close()
})

type EventOptions = { status?: 'draft' | 'published' | 'cancelled'; companyId?: string | null; bannerUrl?: string | null; removed?: boolean }

async function newEvent(options: EventOptions = {}) {
  const rows = await db.query(
    `insert into public.events (host_user_id, company_id, title, summary, format, status, start_at, end_at, timezone, meeting_url, banner_url, removed_at)
     values ($1, $2, 'Placeholder mooring clinic', 'A placeholder session.', 'online', $3, now() + interval '30 days', now() + interval '30 days 2 hours',
       'Asia/Kolkata', 'https://meet.example.com/placeholder', $4, case when $5::boolean then now() else null end)
     returning id`,
    [hostId, options.companyId ?? null, options.status ?? 'draft', options.bannerUrl ?? null, options.removed ?? false],
  )
  return String(rows[0]!.id)
}

const repository = () => createEventDraftDeleteRepository({ transaction: db.transaction })

async function eventExists(eventId: string) {
  return (await db.query(`select 1 from public.events where id = $1`, [eventId])).length === 1
}

async function refusal(userId: string, eventId: string, deleteRepository = repository()): Promise<EventDraftDeleteRefusal | 'deleted'> {
  try {
    await deleteRepository.deleteDraftEvent(userId, eventId)
    return 'deleted'
  } catch (error) {
    if (error instanceof EventDraftDeleteError) return error.code
    throw error
  }
}

describe('deleting a draft event: allowed', () => {
  it('lets the host delete a draft: the event, its search row and nothing else go, and an audit row is written', async () => {
    const eventId = await newEvent()
    const otherId = await newEvent()
    await expect(db.query(`select visibility from public.search_documents where kind = 'event' and entity_id = $1`, [eventId])).resolves.toEqual([{ visibility: 'hidden' }])

    await expect(repository().deleteDraftEvent(hostId, eventId)).resolves.toEqual({ bannerPath: null })

    expect(await eventExists(eventId)).toBe(false)
    expect(await eventExists(otherId)).toBe(true)
    await expect(db.query(`select 1 from public.search_documents where kind = 'event' and entity_id = $1`, [eventId])).resolves.toEqual([])
    await expect(db.query(`select actor_id, action, metadata from public.audit_events where target_type = 'event' and target_id = $1`, [eventId]))
      .resolves.toEqual([{ actor_id: hostId, action: 'event.draft_deleted', metadata: { publisher: 'personal' } }])
  })

  it('lets an organization event manager delete the organization’s draft (the same people who can edit it)', async () => {
    const eventId = await newEvent({ companyId })
    await expect(refusal(eventManagerId, eventId)).resolves.toBe('deleted')
    await expect(db.query(`select metadata from public.audit_events where target_id = $1`, [eventId])).resolves.toEqual([{ metadata: { publisher: 'organization' } }])
  })

  it('returns its uploaded banner for deletion after the commit, unless another event still shows that file', async () => {
    const own = `events/${hostId}/banners/00000000-0000-4000-8000-000000000001.jpg`
    const shared = `events/${hostId}/banners/00000000-0000-4000-8000-000000000002.png`
    await expect(repository().deleteDraftEvent(hostId, await newEvent({ bannerUrl: own }))).resolves.toEqual({ bannerPath: own })
    const sharedDraft = await newEvent({ bannerUrl: shared })
    await newEvent({ bannerUrl: shared, status: 'published' })
    await expect(repository().deleteDraftEvent(hostId, sharedDraft)).resolves.toEqual({ bannerPath: null })
    // An older banner given as a full web address is not a file of ours.
    await expect(repository().deleteDraftEvent(hostId, await newEvent({ bannerUrl: 'https://images.example.com/banner.jpg' }))).resolves.toEqual({ bannerPath: null })
  })
})

describe('deleting a draft event: refused', () => {
  it('refuses anyone who cannot edit it: another member, an organization member without event rights, a missing event', async () => {
    const personal = await newEvent()
    const organization = await newEvent({ companyId })
    await expect(refusal(strangerId, personal)).resolves.toBe('event_forbidden')
    await expect(refusal(eventManagerId, personal)).resolves.toBe('event_forbidden')
    await expect(refusal(recruiterId, organization)).resolves.toBe('event_forbidden')
    await expect(refusal(hostId, '00000000-0000-4000-8000-0000000000ff')).resolves.toBe('event_not_found')
    expect(await eventExists(personal)).toBe(true)
    expect(await eventExists(organization)).toBe(true)
  })

  it('refuses a published or cancelled event', async () => {
    const published = await newEvent({ status: 'published' })
    const cancelled = await newEvent({ status: 'cancelled' })
    await expect(refusal(hostId, published)).resolves.toBe('event_not_draft')
    await expect(refusal(hostId, cancelled)).resolves.toBe('event_not_draft')
    expect(await eventExists(published)).toBe(true)
    expect(await eventExists(cancelled)).toBe(true)
  })

  it('refuses a draft with any registration, free or paid, and never cascades it away', async () => {
    const eventId = await newEvent()
    await db.query(`insert into public.event_attendees (event_id, user_id) values ($1, $2)`, [eventId, attendeeId])
    await expect(refusal(hostId, eventId)).resolves.toBe('event_has_registrations')
    expect(await eventExists(eventId)).toBe(true)
    await expect(db.query(`select 1 from public.event_attendees where event_id = $1`, [eventId])).resolves.toHaveLength(1)
  })

  it.each(['created', 'paid', 'failed', 'refunded', 'cancelled'])('refuses a draft with a payment order in status %s', async (status) => {
    const eventId = await newEvent()
    await db.query(
      `insert into public.event_payment_orders (event_id, profile_id, event_title, amount_minor, currency, provider, status)
       values ($1, $2, 'Placeholder mooring clinic', 50000, 'INR', 'cashfree', $3)`,
      [eventId, attendeeId, status],
    )
    await expect(refusal(hostId, eventId)).resolves.toBe('event_has_payments')
    expect(await eventExists(eventId)).toBe(true)
    await expect(db.query(`select event_id from public.event_payment_orders where event_id = $1`, [eventId])).resolves.toEqual([{ event_id: eventId }])
  })

  it('refuses a draft that was published before and was reported, moderated or suggested to members', async () => {
    const reported = await newEvent()
    await db.query(`insert into public.content_reports (target_type, target_id, reporter_id, reason) values ('event', $1, $2, 'spam')`, [reported, strangerId])
    const dismissed = await newEvent()
    await db.query(`insert into public.suggestion_dismissals (viewer_id, kind, target_id) values ($1, 'event', $2)`, [strangerId, dismissed])
    const audited = await newEvent()
    await db.query(`insert into public.audit_events (actor_id, action, target_type, target_id) values ($1, 'moderation.restored', 'event', $2)`, [strangerId, audited])
    for (const eventId of [reported, dismissed, audited]) {
      await expect(refusal(hostId, eventId)).resolves.toBe('event_was_published')
      expect(await eventExists(eventId)).toBe(true)
    }
  })

  it('refuses a draft removed with its owner’s account or by moderation', async () => {
    const eventId = await newEvent({ removed: true })
    await expect(refusal(hostId, eventId)).resolves.toBe('event_removed')
    expect(await eventExists(eventId)).toBe(true)
  })
})

describe('deleting a draft event: the lock and the race', () => {
  /** A transaction that runs `before` on the same connection just before the first statement matching `pattern`. */
  function interceptingRepository(pattern: RegExp, before: (query: TestQuery) => Promise<void>, seen: string[] = []) {
    return createEventDraftDeleteRepository({
      transaction: (work) => db.transaction((query) => {
        let fired = false
        return work(async (text, values) => {
          seen.push(text.replace(/\s+/g, ' ').trim())
          if (!fired && pattern.test(text)) {
            fired = true
            await before(query)
          }
          return query(text, values)
        })
      }),
    })
  }

  it('locks the event row before it checks anything', async () => {
    const seen: string[] = []
    await interceptingRepository(/$^/, async () => undefined, seen).deleteDraftEvent(hostId, await newEvent())
    expect(seen[0]).toMatch(/^select .* from public\.events e where e\.id = \$2::uuid for update of e$/)
    expect(seen.findIndex((text) => text.startsWith('delete from public.events'))).toBeGreaterThan(1)
  })

  it('refuses when a registration lands after the checks and before the delete: the delete repeats every rule', async () => {
    const eventId = await newEvent()
    const racing = interceptingRepository(/delete from public\.events/, async (query) => {
      await query(`insert into public.event_attendees (event_id, user_id) values ($1, $2)`, [eventId, attendeeId])
    })
    await expect(refusal(hostId, eventId, racing)).resolves.toBe('event_changed')
    expect(await eventExists(eventId)).toBe(true)
  })

  it('refuses when a payment order lands after the checks and before the delete', async () => {
    const eventId = await newEvent()
    const racing = interceptingRepository(/delete from public\.events/, async (query) => {
      await query(
        `insert into public.event_payment_orders (event_id, profile_id, event_title, amount_minor, currency, provider) values ($1, $2, 'Placeholder', 50000, 'INR', 'cashfree')`,
        [eventId, attendeeId],
      )
    })
    await expect(refusal(hostId, eventId, racing)).resolves.toBe('event_changed')
    expect(await eventExists(eventId)).toBe(true)
  })

  it('refuses when the event is published after the checks and before the delete', async () => {
    const eventId = await newEvent()
    const racing = interceptingRepository(/delete from public\.events/, async (query) => {
      await query(`update public.events set status = 'published' where id = $1`, [eventId])
    })
    await expect(refusal(hostId, eventId, racing)).resolves.toBe('event_changed')
    expect(await eventExists(eventId)).toBe(true)
  })
})
