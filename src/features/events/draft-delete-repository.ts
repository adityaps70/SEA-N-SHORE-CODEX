import type { QueryResultRow } from 'pg'
import { withTransaction as databaseTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { EVENT_MANAGER_ACCESS_SQL } from './calendar-repository'
import { isEventBannerStoragePath } from './event-banner-policy'

/**
 * Deleting a draft event for good. Only a draft that nobody else ever touched can go:
 *
 * - it is a draft now, and nothing shows it was ever published: no report, moderation action or admin audit row
 *   names it, and no member dismissed it as a suggestion (only published events are reported or suggested). An
 *   event can be unpublished back to draft and events keep no "first published" date, so a draft that was
 *   published once and left no trace like this cannot be told apart from one that never was;
 * - it was not removed (removed_at: kept for ticket holders or by moderation);
 * - no registration of any kind (event_attendees) and no payment order in any status (event_payment_orders).
 *
 * Who: exactly the people who can edit it (EVENT_MANAGER_ACCESS_SQL, the check updateEvent uses: the host, or an
 * owner, administrator or event manager of its organization).
 *
 * One transaction: the event row is locked first (FOR UPDATE, as registration and checkout lock it before adding a
 * seat or an order), every rule is checked after the lock, and the DELETE repeats the rules itself, so a
 * registration or order that arrives in between is never cascaded away (event_attendees cascades and
 * event_payment_orders is set to null on delete: both are refused here instead). The derived search row is removed
 * with it and an audit row is written. The banner file is deleted by the caller after the commit.
 */

type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>
type Transaction = <T>(work: (query: Query) => Promise<T>) => Promise<T>

function runtimeTransaction<T>(work: (query: Query) => Promise<T>) {
  return databaseTransaction((client: DatabaseQueryClient) => work(async (text, values) => (await client.query(text, values ? [...values] : undefined)).rows))
}

export type EventDraftDeleteRefusal =
  | 'event_not_found'
  | 'event_forbidden'
  | 'event_not_draft'
  | 'event_removed'
  | 'event_was_published'
  | 'event_has_registrations'
  | 'event_has_payments'
  | 'event_changed'

export class EventDraftDeleteError extends Error {
  constructor(readonly code: EventDraftDeleteRefusal) {
    super(code)
    this.name = 'EventDraftDeleteError'
  }
}

/** What the member is told for each refusal. */
export const EVENT_DRAFT_DELETE_MESSAGES: Record<EventDraftDeleteRefusal, string> = {
  event_not_found: 'This event is no longer available.',
  event_forbidden: 'Only the host or an organization event manager can delete this draft.',
  event_not_draft: 'Only a draft event can be deleted. You can cancel a published event instead.',
  event_removed: 'This event can’t be deleted. Contact the Sea N Shore team if you need help with it.',
  event_was_published: 'This event was published before, so it can’t be deleted. You can cancel it instead.',
  event_has_registrations: 'People have registered for this event, so it can’t be deleted. You can cancel it instead.',
  event_has_payments: 'This event has payment records, so it can’t be deleted. You can cancel it instead.',
  event_changed: 'This event changed while you were deleting it. Open it again to check.',
}

/** The rules the DELETE statement repeats (event `e`, viewer $1). */
const DELETABLE_DRAFT_SQL = `
  e.status = 'draft'
  and e.removed_at is null
  and ${EVENT_MANAGER_ACCESS_SQL}
  and not exists (select 1 from public.event_attendees ea where ea.event_id = e.id)
  and not exists (select 1 from public.event_payment_orders o where o.event_id = e.id)
`

type LockedEventRow = QueryResultRow & {
  id: string
  status: string
  removed_at: string | Date | null
  company_id: string | null
  can_edit: boolean
}

type TraceRow = QueryResultRow & {
  has_registrations: boolean
  has_payments: boolean
  was_published: boolean
}

export function createEventDraftDeleteRepository(input: { transaction?: Transaction } = {}) {
  const transaction = input.transaction ?? runtimeTransaction

  /** Deletes the draft or throws EventDraftDeleteError. Returns the banner object to delete after the commit, if any. */
  async function deleteDraftEvent(userId: string, eventId: string): Promise<{ bannerPath: string | null }> {
    return transaction(async (query) => {
      const locked = await query(`
        select e.id, e.status, e.removed_at, e.company_id, ${EVENT_MANAGER_ACCESS_SQL} as can_edit
        from public.events e
        where e.id = $2::uuid
        for update of e
      `, [userId, eventId]) as LockedEventRow[]
      const event = locked[0]
      if (!event) throw new EventDraftDeleteError('event_not_found')
      // Someone who cannot edit it learns nothing more about it.
      if (event.can_edit !== true) throw new EventDraftDeleteError('event_forbidden')
      if (event.status !== 'draft') throw new EventDraftDeleteError('event_not_draft')
      if (event.removed_at) throw new EventDraftDeleteError('event_removed')

      const traces = await query(`
        select
          exists (select 1 from public.event_attendees ea where ea.event_id = $1::uuid) as has_registrations,
          exists (select 1 from public.event_payment_orders o where o.event_id = $1::uuid) as has_payments,
          (
            exists (select 1 from public.content_reports r where r.target_type = 'event' and r.target_id = $1::uuid)
            or exists (select 1 from public.moderation_actions m where m.target_type = 'event' and m.target_id = $1::uuid)
            or exists (select 1 from public.audit_events a where a.target_type = 'event' and a.target_id = $1::text)
            or exists (select 1 from public.suggestion_dismissals d where d.kind = 'event' and d.target_id = $1::uuid)
          ) as was_published
      `, [eventId]) as TraceRow[]
      const trace = traces[0]
      if (trace?.has_payments) throw new EventDraftDeleteError('event_has_payments')
      if (trace?.has_registrations) throw new EventDraftDeleteError('event_has_registrations')
      if (trace?.was_published) throw new EventDraftDeleteError('event_was_published')

      const deleted = await query(`
        delete from public.events e
        where e.id = $2::uuid
          and ${DELETABLE_DRAFT_SQL}
        returning e.id, e.banner_url
      `, [userId, eventId]) as Array<QueryResultRow & { id: string; banner_url: string | null }>
      if (!deleted[0]) throw new EventDraftDeleteError('event_changed')

      // The search index row (kept 'hidden' by its trigger) belongs only to this event.
      await query(`delete from public.search_documents where kind = 'event' and entity_id = $1::uuid`, [eventId])
      await query(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1::uuid, 'event.draft_deleted', 'event', $2::text, $3::jsonb)`,
        [userId, eventId, JSON.stringify({ publisher: event.company_id ? 'organization' : 'personal' })],
      )

      const banner = deleted[0].banner_url
      if (!banner || !isEventBannerStoragePath(banner)) return { bannerPath: null }
      // Keep the file if another event still shows it.
      const shared = await query(`select 1 from public.events where banner_url = $1::text limit 1`, [banner])
      return { bannerPath: shared[0] ? null : banner }
    })
  }

  return { deleteDraftEvent }
}

export type EventDraftDeleteRepository = ReturnType<typeof createEventDraftDeleteRepository>

export const eventDraftDeleteRepository = createEventDraftDeleteRepository()
