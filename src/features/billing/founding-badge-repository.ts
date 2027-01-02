import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { LIFETIME_BILLING_PROVIDER } from './founding-member'

/**
 * The "Founding Member" badge (owner, 28 Dec 2026). A member holds it while they have current lifetime access: an
 * account_subscriptions Creator Pro row with billing_provider 'lifetime' (migration 0118). It appears when the plan
 * starts and goes when a refund ends the access, with nothing to keep in step. The only thing stored for the badge is
 * the member's choice to hide it (public.founding_member_badge_settings, also 0118).
 *
 * Every read here fails closed to "no badge": before 0118 is applied, or if the database cannot answer, names show
 * without it and nothing else on the page is affected.
 */

type Query = <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<T[]>

const defaultQuery: Query = (text, values) => databaseQuery(text, values)

/** At most this many members are looked up in one call (a feed page with comments stays far below it). */
export const FOUNDING_BADGE_LOOKUP_LIMIT = 500

const CURRENT_LIFETIME_SQL = `
  s.billing_provider = '${LIFETIME_BILLING_PROVIDER}'
  and s.status in ('trialing', 'active', 'past_due')
  and (s.current_period_ends_at is null or s.current_period_ends_at > $2::timestamptz)`

let tableSeen = false

/** True once migration 0118's badge table exists. Only a positive answer is remembered (the migration may run later). */
export async function foundingBadgeSupported(query: Query = defaultQuery) {
  if (tableSeen) return true
  const [row] = await query<{ present: boolean }>(`select to_regclass('public.founding_member_badge_settings') is not null as present`)
  tableSeen = row?.present === true
  return tableSeen
}

/** Test hook: forget that the table was seen. */
export function resetFoundingBadgeSupportForTests() {
  tableSeen = false
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Of these members, the ones whose badge shows: current lifetime access and not hidden by the member. Never throws:
 * any failure (or no 0118 yet) is an empty set.
 */
export async function listVisibleFoundingBadges(profileIds: readonly string[], now: Date = new Date(), query: Query = defaultQuery): Promise<Set<string>> {
  const ids = [...new Set(profileIds.filter((id) => typeof id === 'string' && UUID.test(id)))].slice(0, FOUNDING_BADGE_LOOKUP_LIMIT)
  if (!ids.length) return new Set()
  try {
    if (!(await foundingBadgeSupported(query))) return new Set()
    const rows = await query<{ profile_id: string }>(
      `select distinct s.profile_id::text as profile_id
       from public.account_subscriptions s
       where s.profile_id = any($1::uuid[]) and ${CURRENT_LIFETIME_SQL}
         and not exists (
           select 1 from public.founding_member_badge_settings b
           where b.profile_id = s.profile_id and b.hidden
         )`,
      [ids, now.toISOString()],
    )
    return new Set(rows.map((row) => row.profile_id))
  } catch {
    return new Set()
  }
}

export type OwnFoundingBadge = { holds: boolean; hidden: boolean }

/** The member's own badge: do they hold it, and have they hidden it? `holds: false` on any failure. */
export async function readOwnFoundingBadge(profileId: string, now: Date = new Date(), query: Query = defaultQuery): Promise<OwnFoundingBadge> {
  if (!UUID.test(profileId)) return { holds: false, hidden: false }
  try {
    if (!(await foundingBadgeSupported(query))) return { holds: false, hidden: false }
    const [row] = await query<{ holds: boolean; hidden: boolean }>(
      `select
         exists (select 1 from public.account_subscriptions s where s.profile_id = $1::uuid and ${CURRENT_LIFETIME_SQL}) as holds,
         coalesce((select b.hidden from public.founding_member_badge_settings b where b.profile_id = $1::uuid), false) as hidden`,
      [profileId, now.toISOString()],
    )
    return { holds: row?.holds === true, hidden: row?.hidden === true }
  } catch {
    return { holds: false, hidden: false }
  }
}

export class FoundingBadgeNotHeldError extends Error {
  constructor() {
    super('Only a Founding Member can show or hide the Founding Member badge.')
    this.name = 'FoundingBadgeNotHeldError'
  }
}

/** Show or hide the member's own badge. Only a member who holds it may change it. Returns the new state. */
export async function setFoundingBadgeHidden(profileId: string, hidden: boolean, now: Date = new Date(), query: Query = defaultQuery): Promise<OwnFoundingBadge> {
  const current = await readOwnFoundingBadge(profileId, now, query)
  if (!current.holds) throw new FoundingBadgeNotHeldError()
  await query(
    `insert into public.founding_member_badge_settings (profile_id, hidden, updated_at)
     values ($1::uuid, $2::boolean, now())
     on conflict (profile_id) do update set hidden = excluded.hidden, updated_at = excluded.updated_at`,
    [profileId, hidden],
  )
  return { holds: true, hidden }
}
