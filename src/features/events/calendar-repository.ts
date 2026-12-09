import type { QueryResultRow } from 'pg'
import { query, withTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { planVisibleSql } from '@/features/billing/plan-visibility'
import { resolveEventBannerReference } from './event-banner-media'
import { isPaymentCurrency } from '@/features/payments/currency'
import { isEventBannerStoragePath } from './event-banner-policy'
import type {
  CalendarEvent,
  CalendarEventCreateInput,
  CalendarEventFilters,
  CalendarEventFormat,
  CalendarEventInput,
  CalendarEventStatus,
  CalendarSpeakerDetail,
  PublicCalendarEvent,
} from './calendar-types'

type CalendarEventRow = QueryResultRow & {
  id: string
  host_user_id: string
  host_name: string
  host_slug: string | null
  company_id?: string | null
  publisher_name?: string | null
  publisher_slug?: string | null
  publisher_verified?: boolean | null
  title: string
  summary: string
  description: string
  category: CalendarEvent['category']
  event_type: CalendarEvent['eventType']
  format: CalendarEventFormat
  status: CalendarEventStatus
  start_at: string | Date
  end_at: string | Date
  timezone: string
  location_name: string | null
  location_address: string | null
  city: string | null
  country: string | null
  meeting_url: string | null
  topics: string[] | null
  agenda: unknown
  speakers: string[] | null
  speaker_details: unknown
  capacity: number | null
  banner_url: string | null
  registration_mode: CalendarEvent['registrationMode']
  registration_closes_at: string | Date | null
  is_paid?: boolean | null
  price_minor?: string | number | null
  currency?: string | null
  attendee_count: string | number
  viewer_is_attending: boolean
  viewer_has_paid?: boolean | null
  viewer_is_host: boolean
  hidden_for_plan?: boolean | null
  registration_open: boolean
  is_past: boolean
  created_at: string | Date
  updated_at: string | Date
}

/** SQL predicate: viewer $1 hosts event `e` or manages events for its organisation. */
export const EVENT_MANAGER_ACCESS_SQL = `
  (
    e.host_user_id = $1::uuid
    or (
      e.company_id is not null
      and exists (
        select 1
        from public.company_members manager_cm
        where manager_cm.company_id = e.company_id
          and manager_cm.user_id = $1::uuid
          and manager_cm.approved_at is not null
          and manager_cm.role::text in ('owner', 'administrator', 'event_manager')
      )
    )
  )
`

/**
 * SQL predicate: others may see event `e` (its owner's plan has not ended; see
 * billing/plan-visibility). Hosts, organization event managers and ticket holders
 * still reach a hidden event through getEvent.
 */
const EVENT_PLAN_VISIBLE_SQL = planVisibleSql('event', 'e')

/**
 * Listed and open to new registrations: not removed with its owner's account (removed_at,
 * kept only for existing ticket holders) and the owner's plan has not ended.
 */
const EVENT_OPEN_SQL = `(e.removed_at is null and ${EVENT_PLAN_VISIBLE_SQL})`

type EventPublisherScopeRow = QueryResultRow & {
  company_id: string | null
}

type EventLockRow = QueryResultRow & {
  id: string
  host_user_id: string
  status: CalendarEventStatus
  end_at: string | Date
  capacity: number | null
  registration_mode: CalendarEvent['registrationMode']
  registration_closes_at: string | Date | null
  is_paid?: boolean | null
}

const EVENT_SELECT = `
  select
    e.id,
    e.host_user_id,
    p.full_name as host_name,
    p.slug as host_slug,
    e.company_id,
    case when e.company_id is null then p.full_name else c.name end as publisher_name,
    case when e.company_id is null then p.slug else c.slug end as publisher_slug,
    case
      when e.company_id is null then exists (
        select 1
        from public.feature_verifications publisher_fv
        where publisher_fv.profile_id = e.host_user_id
          and publisher_fv.verification_type = 'event_host'
          and publisher_fv.status = 'approved'
      )
      else coalesce(c.is_verified, false)
    end as publisher_verified,
    e.title,
    e.summary,
    e.description,
    e.category,
    e.event_type,
    e.format,
    e.status,
    e.start_at,
    e.end_at,
    e.timezone,
    e.location_name,
    e.location_address,
    e.city,
    e.country,
    case
      when ${EVENT_MANAGER_ACCESS_SQL}
        or exists (
          select 1 from public.event_attendees access_ea
          where access_ea.event_id = e.id and access_ea.user_id = $1::uuid
        )
      then e.meeting_url
      else null
    end as meeting_url,
    e.topics,
    e.agenda,
    e.speakers,
    e.speaker_details,
    e.capacity,
    e.banner_url,
    e.registration_mode,
    e.registration_closes_at,
    e.is_paid,
    e.price_minor,
    e.currency,
    (select count(*)::bigint from public.event_attendees count_ea where count_ea.event_id = e.id) as attendee_count,
    exists (
      select 1 from public.event_attendees viewer_ea
      where viewer_ea.event_id = e.id and viewer_ea.user_id = $1::uuid
    ) as viewer_is_attending,
    exists (
      select 1 from public.event_attendees paid_ea
      where paid_ea.event_id = e.id and paid_ea.user_id = $1::uuid and paid_ea.payment_order_id is not null
    ) as viewer_has_paid,
    ${EVENT_MANAGER_ACCESS_SQL} as viewer_is_host,
    not ${planVisibleSql('event', 'e', { organizationClosure: false })} as hidden_for_plan,
    (
      e.status = 'published'
      and ${EVENT_OPEN_SQL}
      and e.end_at > now()
      and e.registration_mode = 'open'
      and (e.registration_closes_at is null or e.registration_closes_at > now())
      and (
        e.capacity is null
        or (select count(*) from public.event_attendees capacity_ea where capacity_ea.event_id = e.id) < e.capacity
        or exists (
          select 1 from public.event_attendees registered_ea
          where registered_ea.event_id = e.id and registered_ea.user_id = $1::uuid
        )
      )
    ) as registration_open,
    (e.end_at <= now()) as is_past,
    e.created_at,
    e.updated_at
  from public.events e
  join public.profiles p on p.id = e.host_user_id
  left join public.companies c on c.id = e.company_id
`

function iso(value: string | Date) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function nullableIso(value: string | Date | null) {
  return value ? iso(value) : null
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function speakerDetails(value: unknown): CalendarSpeakerDetail[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const candidate = item as Record<string, unknown>
    if (typeof candidate.name !== 'string') return []
    return [{
      name: candidate.name,
      title: typeof candidate.title === 'string' ? candidate.title : '',
      organization: typeof candidate.organization === 'string' ? candidate.organization : '',
    }]
  })
}

function mapEvent(row: CalendarEventRow): CalendarEvent {
  return {
    id: row.id,
    hostUserId: row.host_user_id,
    hostName: row.host_name,
    hostSlug: row.host_slug,
    publisherType: row.company_id ? 'organization' : 'personal',
    companyId: row.company_id ?? null,
    publisherName: row.publisher_name ?? row.host_name,
    publisherSlug: row.publisher_slug ?? row.host_slug,
    publisherVerified: Boolean(row.publisher_verified),
    title: row.title,
    summary: row.summary,
    description: row.description,
    category: row.category,
    eventType: row.event_type,
    format: row.format,
    status: row.status,
    startAt: iso(row.start_at),
    endAt: iso(row.end_at),
    timezone: row.timezone,
    locationName: row.location_name,
    locationAddress: row.location_address,
    city: row.city,
    country: row.country,
    meetingUrl: row.meeting_url,
    topics: row.topics ?? [],
    agenda: stringList(row.agenda),
    speakers: row.speakers ?? [],
    speakerDetails: speakerDetails(row.speaker_details),
    capacity: row.capacity,
    bannerUrl: row.banner_url,
    bannerStoragePath: row.banner_url && isEventBannerStoragePath(row.banner_url) ? row.banner_url : null,
    registrationMode: row.registration_mode,
    registrationClosesAt: nullableIso(row.registration_closes_at),
    pricing: row.is_paid ? 'paid' : 'free',
    priceMinor: row.is_paid && row.price_minor !== null && row.price_minor !== undefined ? Number(row.price_minor) : null,
    currency: row.is_paid && isPaymentCurrency(row.currency) ? row.currency : null,
    attendeeCount: Number(row.attendee_count ?? 0),
    viewerIsAttending: row.viewer_is_attending,
    viewerHasPaid: Boolean(row.viewer_has_paid),
    viewerIsHost: row.viewer_is_host === true,
    hiddenForPlan: row.hidden_for_plan === true,
    registrationOpen: row.registration_open,
    isPast: row.is_past,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  }
}

function eventValues(input: CalendarEventInput) {
  return [
    input.title,
    input.summary,
    input.description,
    input.category,
    input.eventType,
    input.format,
    input.status,
    input.startAt,
    input.endAt,
    input.timezone,
    input.locationName,
    input.locationAddress,
    input.city,
    input.country,
    input.meetingUrl,
    input.topics,
    JSON.stringify(input.agenda),
    input.speakers,
    JSON.stringify(input.speakerDetails),
    input.capacity,
    input.bannerUrl,
    input.registrationMode,
    input.registrationClosesAt,
    input.pricing === 'paid',
    input.pricing === 'paid' ? input.priceMinor : null,
    input.pricing === 'paid' ? input.currency : null,
  ] as const
}

function normalizedFilters(filters: CalendarEventFilters | string = '') {
  const normalized = typeof filters === 'string' ? { search: filters } : filters
  return {
    search: (normalized.search ?? '').trim().slice(0, 160),
    category: normalized.category ?? '',
    eventType: normalized.eventType ?? '',
    format: normalized.format ?? '',
    location: (normalized.location ?? '').trim().slice(0, 160),
  }
}

/** viewerId null: a signed-out visitor (no host, attendee, ticket or joining-link access). */
async function rowsForViewer(viewerId: string | null, whereSql: string, values: readonly unknown[]) {
  const rows = await query<CalendarEventRow>(`${EVENT_SELECT}\n${whereSql}`, [viewerId, ...values])
  return Promise.all(rows.map(async (row) => {
    const event = mapEvent(row)
    return { ...event, bannerUrl: await resolveEventBannerReference(row.banner_url) }
  }))
}

// One search box on /events: the text can be a title, topic, host (member or organization) or a place.
function eventSearchSql(parameter: string) {
  const pattern = `('%' || ${parameter}::text || '%')`
  return `(
        ${parameter}::text = '' or
        e.title ilike ${pattern} or
        coalesce(e.summary, '') ilike ${pattern} or
        coalesce(e.description, '') ilike ${pattern} or
        exists (select 1 from unnest(e.topics) topic where topic ilike ${pattern}) or
        p.full_name ilike ${pattern} or
        coalesce(c.name, '') ilike ${pattern} or
        coalesce(e.location_name, '') ilike ${pattern} or
        coalesce(e.location_address, '') ilike ${pattern} or
        coalesce(e.city, '') ilike ${pattern} or
        coalesce(e.country, '') ilike ${pattern}
      )`
}

function eventPlaceSql(parameter: string) {
  const pattern = `('%' || ${parameter}::text || '%')`
  return `(
        ${parameter}::text = '' or
        coalesce(e.location_name, '') ilike ${pattern} or
        coalesce(e.location_address, '') ilike ${pattern} or
        coalesce(e.city, '') ilike ${pattern} or
        coalesce(e.country, '') ilike ${pattern}
      )`
}

async function listDiscoverEvents(viewerId: string, filters: CalendarEventFilters | string = '') {
  const value = normalizedFilters(filters)
  return rowsForViewer(viewerId, `
    where e.status = 'published'
      and ${EVENT_OPEN_SQL}
      and e.end_at > now()
      and ${eventSearchSql('$2')}
      and ($3::text = '' or e.category = $3::text)
      and ($4::text = '' or e.event_type = $4::text)
      and ($5::text = '' or e.format = $5::text)
      and ${eventPlaceSql('$6')}
    order by e.start_at asc
    limit 100
  `, [value.search, value.category, value.eventType, value.format, value.location])
}

export type EventsForYouInput = {
  categories: readonly string[]
  city: string | null
  country: string | null
  limit: number
  weights: {
    windowDays: number; hostFollowedOrConnected: number; connectionAttending: number; connectionAttendingCap: number
    topicMatch: number; sameCity: number; sameCountry: number; online: number
  }
}

/**
 * Round G (G5): the events "For you" tab. Upcoming within 60 days, scored by a host the member
 * follows or is connected to, connections attending (a count only: attendees are never named),
 * a category that suits their department, and the same city or country for in-person events
 * (online events are always eligible); soonest first among equals. Never an event they registered
 * for, a cancelled or full event, or one they dismissed.
 */
async function listEventsForYou(viewerId: string, input: EventsForYouInput) {
  const W = input.weights
  const ranked = await query<{ id: string; connections_attending: string | number; host_known: boolean; topic: boolean; same_city: boolean; same_country: boolean }>(
    `with viewer_connections as (
       select case when c.user_low_id = $1 then c.user_high_id else c.user_low_id end as id
       from public.connections c
       where c.status = 'accepted' and (c.user_low_id = $1 or c.user_high_id = $1)
     ),
     candidates as (
       select e.id, e.start_at,
         (e.host_user_id in (select id from viewer_connections)
           or exists (select 1 from public.follows f where f.follower_id = $1 and f.following_id = e.host_user_id)
           or (e.company_id is not null and exists (select 1 from public.organization_follows of where of.follower_id = $1 and of.company_id = e.company_id))) as host_known,
         (select count(*) from public.event_attendees a where a.event_id = e.id and a.user_id in (select id from viewer_connections))::int as connections_attending,
         e.category = any($3::text[]) as topic,
         (e.format <> 'online' and $4::text <> '' and lower(e.city) = lower($4::text)) as same_city,
         (e.format <> 'online' and $5::text <> '' and lower(e.country) = lower($5::text)) as same_country,
         e.format in ('online', 'hybrid') as online
       from public.events e
       where e.status = 'published'
         and ${EVENT_OPEN_SQL}
         and e.end_at > now()
         and e.start_at < now() + make_interval(days => $2::int)
         and e.host_user_id <> $1
         and not exists (select 1 from public.event_attendees mine where mine.event_id = e.id and mine.user_id = $1)
         and (e.capacity is null or (select count(*) from public.event_attendees seats where seats.event_id = e.id) < e.capacity)
         and not exists (
           select 1 from public.suggestion_dismissals d
           where d.viewer_id = $1 and d.kind = 'event' and d.target_id = e.id and d.created_at > now() - interval '180 days'
         )
         and not exists (
           select 1 from public.user_blocks b
           where (b.blocker_id = $1 and b.blocked_id = e.host_user_id) or (b.blocker_id = e.host_user_id and b.blocked_id = $1)
         )
     )
     select c.*
     from candidates c
     order by
       case when c.host_known then $6::real else 0 end
       + least(c.connections_attending * $7::real, $8::real)
       + case when c.topic then $9::real else 0 end
       + case when c.same_city then $10::real when c.same_country then $11::real else 0 end
       + case when c.online then $12::real else 0 end desc,
       c.start_at asc, c.id
     limit $13`,
    [viewerId, W.windowDays, [...input.categories], input.city ?? '', input.country ?? '',
      W.hostFollowedOrConnected, W.connectionAttending, W.connectionAttendingCap, W.topicMatch, W.sameCity, W.sameCountry, W.online,
      Math.min(Math.max(Math.trunc(input.limit), 1), 50)],
  )
  if (!ranked.length) return []
  const events = await rowsForViewer(viewerId, `where e.id = any($2::uuid[])`, [ranked.map((row) => row.id)])
  const byId = new Map(events.map((event) => [event.id, event]))
  return ranked.flatMap((row) => {
    const event = byId.get(row.id)
    if (!event) return []
    const attending = Number(row.connections_attending)
    const reason = row.host_known ? `From ${event.publisherName ?? 'a host'} you follow or know`
      : attending > 0 ? `${attending} connection${attending === 1 ? '' : 's'} attending`
        : row.same_city || row.same_country ? `Near you${event.city ? ` in ${event.city}` : ''}`
          : row.topic ? 'Matches your department' : null
    return [{ ...event, reason }]
  })
}

/** Upcoming published events hosted as one organization (organization page Events tab). */
async function listOrganizationEvents(viewerId: string, companyId: string, limit = 30) {
  return rowsForViewer(viewerId, `
    where e.company_id = $2::uuid
      and e.status = 'published'
      and ${EVENT_OPEN_SQL}
      and e.end_at > now()
    order by e.start_at asc
    limit $3
  `, [companyId, Math.min(Math.max(Math.trunc(limit), 1), 100)])
}

async function listMyEvents(userId: string) {
  return rowsForViewer(userId, `
    join public.event_attendees my_ea on my_ea.event_id = e.id and my_ea.user_id = $1::uuid
    where e.end_at > now()
    order by e.start_at asc
    limit 100
  `, [])
}

async function listMyPastEvents(userId: string) {
  return rowsForViewer(userId, `
    join public.event_attendees my_ea on my_ea.event_id = e.id and my_ea.user_id = $1::uuid
    where e.end_at <= now()
    order by e.end_at desc
    limit 100
  `, [])
}

async function listHostedEvents(userId: string) {
  return rowsForViewer(userId, `
    where ${EVENT_MANAGER_ACCESS_SQL}
    order by case when e.end_at > now() then 0 else 1 end, e.start_at asc
    limit 200
  `, [])
}

// Round H (H2): the public archive ("Knowledge library") lists sessions that took place; cancelled
// events stay visible to their hosts and ticket holders (listMyEvents, the event page), not here.
async function listPastEvents(viewerId: string, filters: CalendarEventFilters | string = '') {
  const value = normalizedFilters(filters)
  return rowsForViewer(viewerId, `
    where e.status = 'published'
      and ${EVENT_OPEN_SQL}
      and e.end_at <= now()
      and ${eventSearchSql('$2')}
      and ($3::text = '' or e.category = $3::text)
      and ($4::text = '' or e.event_type = $4::text)
      and ($5::text = '' or e.format = $5::text)
      and ${eventPlaceSql('$6')}
    order by e.end_at desc
    limit 30
  `, [value.search, value.category, value.eventType, value.format, value.location])
}

async function getEvent(eventId: string, viewerId: string) {
  const rows = await rowsForViewer(viewerId, `
    where e.id = $2::uuid
      and (e.status <> 'draft' or ${EVENT_MANAGER_ACCESS_SQL})
      and (
        ${EVENT_OPEN_SQL}
        or ${EVENT_MANAGER_ACCESS_SQL}
        or exists (
          select 1 from public.event_attendees holder_ea
          where holder_ea.event_id = e.id and holder_ea.user_id = $1::uuid
        )
      )
    limit 1
  `, [eventId])
  return rows[0] ?? null
}

/**
 * SEO round 1 (6): an event page for signed-out visitors and search engines. Published and cancelled events
 * that members may see listed (not removed with the owner's account, the owner's plan has not ended); drafts
 * are not found. It reads nothing about a viewer and never the joining link. A member hosting in their own
 * name is named only when they let search engines show their profile; otherwise the host is left unnamed.
 */
async function getPublicEvent(eventId: string): Promise<PublicCalendarEvent | null> {
  const rows = await rowsForViewer(null, `
    where e.id = $2::uuid
      and e.status <> 'draft'
      and ${EVENT_OPEN_SQL}
    limit 1
  `, [eventId])
  const event = rows[0]
  if (!event) return null
  const hostNamed = event.publisherType === 'organization' || await hostAllowsSearch(event.hostUserId)
  return publicEvent(event, hostNamed)
}

async function hostAllowsSearch(profileId: string) {
  const rows = await query<{ allowed: boolean } & QueryResultRow>(`
    select coalesce(mp.allow_search_indexing, false) as allowed
    from public.profiles p
    left join public.member_preferences mp on mp.profile_id = p.id
    where p.id = $1::uuid and p.account_status = 'active' and p.slug is not null
    limit 1
  `, [profileId]).catch(() => [])
  return rows[0]?.allowed === true
}

/**
 * Only what the host published for everyone: nothing about viewers, attendees' access or the joining link,
 * and (unless named) not the personal host. An allowlist, so a field added to CalendarEvent later stays private.
 */
export function publicEvent(event: CalendarEvent, hostNamed: boolean): PublicCalendarEvent {
  return {
    id: event.id,
    title: event.title,
    summary: event.summary,
    description: event.description,
    category: event.category,
    eventType: event.eventType,
    format: event.format,
    status: event.status,
    startAt: event.startAt,
    endAt: event.endAt,
    timezone: event.timezone,
    locationName: event.locationName,
    locationAddress: event.locationAddress,
    city: event.city,
    country: event.country,
    topics: event.topics,
    agenda: event.agenda,
    speakers: event.speakers,
    speakerDetails: event.speakerDetails,
    capacity: event.capacity,
    bannerUrl: event.bannerUrl,
    registrationMode: event.registrationMode,
    registrationClosesAt: event.registrationClosesAt,
    pricing: event.pricing,
    priceMinor: event.priceMinor,
    currency: event.currency,
    attendeeCount: event.attendeeCount,
    registrationOpen: event.registrationOpen,
    isPast: event.isPast,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
    publisherType: event.publisherType,
    publisherName: hostNamed ? event.publisherName : null,
    publisherSlug: hostNamed ? event.publisherSlug : null,
    publisherVerified: hostNamed ? event.publisherVerified : false,
    hostNamed,
  }
}

/**
 * SEO round 1 (6): events for the sitemap: published, listed (as getPublicEvent) and not yet ended.
 * Ended events leave the sitemap and their pages carry noindex.
 */
async function listPublicEventsForSitemap(limit = 50_000) {
  const rows = await query<{ id: string; updated_at: string | Date } & QueryResultRow>(`
    select e.id, e.updated_at
    from public.events e
    where e.status = 'published'
      and e.end_at > now()
      and ${EVENT_OPEN_SQL}
    order by e.start_at asc, e.id asc
    limit $1
  `, [Math.min(Math.max(Math.trunc(limit), 1), 50_000)])
  return rows.map((row) => ({ id: row.id, updatedAt: iso(row.updated_at) }))
}

async function getManagedEventPublisher(userId: string, eventId: string) {
  const rows = await query<EventPublisherScopeRow>(`
    select e.company_id
    from public.events e
    where e.id = $2::uuid
      and ${EVENT_MANAGER_ACCESS_SQL}
    limit 1
  `, [userId, eventId])

  const row = rows[0]
  return row ? { companyId: row.company_id ?? null } : null
}

async function createEvent(hostUserId: string, input: CalendarEventCreateInput) {
  let companyId: string | null = null

  if (input.publisherType === 'organization') {
    const memberships = await query<{ role: string; approved_at: string | Date | null } & QueryResultRow>(`
      select role::text as role, approved_at
      from public.company_members
      where company_id = $1::uuid
        and user_id = $2::uuid
        and approved_at is not null
        and role::text in ('owner', 'administrator', 'event_manager')
      limit 1
    `, [input.companyId, hostUserId])

    if (!memberships[0]) throw new Error('event_forbidden')
    companyId = input.companyId
  }

  const values = eventValues(input)
  const rows = await query<{ id: string } & QueryResultRow>(`
    insert into public.events (
      host_user_id, company_id, title, summary, description, category, event_type, format, status, start_at, end_at, timezone,
      location_name, location_address, city, country, meeting_url, topics, agenda, speakers, speaker_details,
      capacity, banner_url, registration_mode, registration_closes_at, is_paid, price_minor, currency
    ) values (
      $1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::text, $10::timestamptz, $11::timestamptz, $12::text,
      $13::text, $14::text, $15::text, $16::text, $17::text, $18::text[], $19::jsonb, $20::text[], $21::jsonb,
      $22::integer, $23::text, $24::text, $25::timestamptz, $26::boolean, $27::bigint, $28::text
    ) returning id
  `, [hostUserId, companyId, ...values])
  const id = rows[0]?.id
  if (!id) throw new Error('event_create_failed')
  return id
}

async function updateEvent(hostUserId: string, eventId: string, input: CalendarEventInput) {
  const values = eventValues(input)
  const rows = await query<{ id: string } & QueryResultRow>(`
    update public.events e set
      title=$3::text, summary=$4::text, description=$5::text, category=$6::text, event_type=$7::text,
      format=$8::text, status=$9::text, start_at=$10::timestamptz, end_at=$11::timestamptz, timezone=$12::text,
      location_name=$13::text, location_address=$14::text, city=$15::text, country=$16::text, meeting_url=$17::text,
      topics=$18::text[], agenda=$19::jsonb, speakers=$20::text[], speaker_details=$21::jsonb,
      capacity=$22::integer, banner_url=$23::text, registration_mode=$24::text, registration_closes_at=$25::timestamptz,
      is_paid=$26::boolean, price_minor=$27::bigint, currency=$28::text,
      updated_at=now()
    where e.id=$2::uuid
      and e.status <> 'cancelled'
      and ${EVENT_MANAGER_ACCESS_SQL}
    returning e.id
  `, [hostUserId, eventId, ...values])
  if (!rows[0]) throw new Error('event_forbidden')
}

async function cancelEvent(hostUserId: string, eventId: string) {
  const rows = await query<{ id: string } & QueryResultRow>(`
    update public.events e
    set status='cancelled', updated_at=now()
    where e.id=$2::uuid
      and e.status <> 'cancelled'
      and ${EVENT_MANAGER_ACCESS_SQL}
    returning e.id
  `, [hostUserId, eventId])
  if (!rows[0]) throw new Error('event_forbidden')
}

async function countAttendees(client: DatabaseQueryClient, eventId: string) {
  const result = await client.query<{ count: string } & QueryResultRow>(
    'select count(*)::bigint as count from public.event_attendees where event_id=$1::uuid',
    [eventId],
  )
  return Number(result.rows[0]?.count ?? 0)
}

async function attendEvent(userId: string, eventId: string) {
  return withTransaction(async (client) => {
    const result = await client.query<EventLockRow & { plan_visible?: boolean | null }>(`
      select e.id, e.host_user_id, e.status, e.end_at, e.capacity, e.registration_mode, e.registration_closes_at, e.is_paid,
        ${EVENT_OPEN_SQL} as plan_visible
      from public.events e
      where e.id=$1::uuid
      for update of e
    `, [eventId])
    const event = result.rows[0]
    if (!event) throw new Error('event_not_found')
    // The host's plan ended: the event is hidden and takes no new registrations.
    if (event.plan_visible === false) throw new Error('event_not_open')
    if (event.host_user_id === userId) throw new Error('event_host_cannot_attend')
    if (event.is_paid) throw new Error('event_requires_payment')
    if (event.status !== 'published' || new Date(event.end_at).getTime() <= Date.now()) throw new Error('event_not_open')
    if (event.registration_mode !== 'open') throw new Error('event_not_open')
    if (event.registration_closes_at && new Date(event.registration_closes_at).getTime() <= Date.now()) throw new Error('event_not_open')

    const existing = await client.query<QueryResultRow>(
      'select 1 from public.event_attendees where event_id=$1::uuid and user_id=$2::uuid',
      [eventId, userId],
    )
    if (existing.rows[0]) return

    const attendeeCount = await countAttendees(client, eventId)
    if (event.capacity !== null && attendeeCount >= event.capacity) throw new Error('event_full')

    await client.query(`
      insert into public.event_attendees (event_id, user_id)
      values ($1::uuid, $2::uuid)
      on conflict (event_id, user_id) do nothing
    `, [eventId, userId])
  })
}

async function withdrawAttendance(userId: string, eventId: string) {
  const removed = await query<QueryResultRow>(
    'delete from public.event_attendees where event_id=$1::uuid and user_id=$2::uuid and payment_order_id is null returning event_id',
    [eventId, userId],
  )
  if (removed[0]) return
  // Paid seats are cancelled through the organiser and the Sea N Shore team so the refund is handled.
  const paid = await query<QueryResultRow>(
    'select 1 from public.event_attendees where event_id=$1::uuid and user_id=$2::uuid and payment_order_id is not null',
    [eventId, userId],
  )
  if (paid[0]) throw new Error('event_paid_registration')
}

export const calendarEventRepository = {
  listDiscoverEvents,
  listEventsForYou,
  listOrganizationEvents,
  listMyEvents,
  listMyPastEvents,
  listHostedEvents,
  listPastEvents,
  getEvent,
  getPublicEvent,
  listPublicEventsForSitemap,
  getManagedEventPublisher,
  createEvent,
  updateEvent,
  cancelEvent,
  attendEvent,
  withdrawAttendance,
}
