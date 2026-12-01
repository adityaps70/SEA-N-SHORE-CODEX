import { createHash } from 'node:crypto'
import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import type { AdminUserStatus } from './repository'

/**
 * Sign-up protection, rule 6 (owner, 1 Dec): Admin › Users › Possibly linked accounts. Accounts whose FIRST sign-in
 * (their earliest auth_sessions row) came from the same network (the same keyed ip_hash) and that were created
 * within the configured window of each other. Groups of two or more, newest first, from the last 30 days.
 *
 * The page never sees an IP address or an ip_hash: each group carries only a short opaque label (6 hex characters of
 * a SHA-256 of the hash), so an administrator can tell groups apart, and groups from the same network share a label.
 * Nothing is suspended automatically; the page offers Suspend selected (bulk-suspend-actions.ts).
 */
type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

export const LINKED_ACCOUNTS_LOOKBACK_DAYS = 30
export const LINKED_ACCOUNTS_MAX_GROUPS = 100
/** Rows read at most (accounts that share a first network with at least one other account). */
const MAX_ROWS = 5000

export type LinkedAccount = {
  id: string
  fullName: string
  slug: string | null
  status: AdminUserStatus
  isAdministrator: boolean
  createdAt: string
}

export type LinkedAccountGroup = {
  /** Short and opaque; never the IP address or its hash. */
  label: string
  size: number
  newestCreatedAt: string
  accounts: LinkedAccount[]
}

const STATUSES: readonly AdminUserStatus[] = ['active', 'restricted', 'suspended', 'deletion_requested']

export function linkedGroupLabel(ipHash: string) {
  return createHash('sha256').update(`sea-n-shore/linked-accounts/${ipHash}`).digest('hex').slice(0, 6)
}

function iso(value: unknown) {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString()
}

type Row = { ipHash: string; account: LinkedAccount; createdMs: number }

/**
 * Pure: within one network, accounts are grouped from the earliest one: every account created within the window of
 * the group's first account joins it, so every two accounts in a group were created within the window of each other.
 */
export function groupLinkedAccounts(rows: Row[], windowHours: number, maxGroups = LINKED_ACCOUNTS_MAX_GROUPS): LinkedAccountGroup[] {
  const windowMs = windowHours * 60 * 60 * 1000
  const byHash = new Map<string, Row[]>()
  for (const row of rows) byHash.set(row.ipHash, [...(byHash.get(row.ipHash) ?? []), row])

  const groups: Array<LinkedAccountGroup & { newestMs: number }> = []
  for (const [ipHash, members] of byHash) {
    const sorted = [...members].sort((a, b) => a.createdMs - b.createdMs || a.account.id.localeCompare(b.account.id))
    let current: Row[] = []
    const flush = () => {
      if (current.length >= 2) {
        const newest = current[current.length - 1]!
        groups.push({
          label: linkedGroupLabel(ipHash),
          size: current.length,
          newestCreatedAt: newest.account.createdAt,
          newestMs: newest.createdMs,
          accounts: current.map((row) => row.account),
        })
      }
      current = []
    }
    for (const row of sorted) {
      if (current.length && row.createdMs - current[0]!.createdMs > windowMs) flush()
      current.push(row)
    }
    flush()
  }

  return groups
    .sort((a, b) => b.newestMs - a.newestMs || a.label.localeCompare(b.label))
    .slice(0, maxGroups)
    .map((group): LinkedAccountGroup => ({ label: group.label, size: group.size, newestCreatedAt: group.newestCreatedAt, accounts: group.accounts }))
}

export function createLinkedAccountsRepository(input: { query?: Query } = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))

  return {
    /** Platform administrators only (checked again in SQL). */
    async listGroups(adminId: string, options: { windowHours: number; now?: Date }): Promise<LinkedAccountGroup[]> {
      const allowed = await queryRows(
        `select true as allowed from public.user_roles where user_id = $1 and role::text = 'administrator' limit 1`,
        [adminId],
      )
      if (!allowed.length) throw new Error('admin_forbidden')

      const rows = await queryRows(
        `with recent as (
           select p.id
           from public.profiles p
           where p.created_at > $1::timestamptz - make_interval(days => $2::int)
             and p.created_at <= $1::timestamptz
             and not p.is_load_test
             and p.account_status <> 'deletion_requested'
         ),
         first_sign_in as (
           select distinct on (s.profile_id) s.profile_id, s.ip_hash
           from public.auth_sessions s
           join recent r on r.id = s.profile_id
           order by s.profile_id, s.created_at asc, s.id asc
         ),
         shared as (
           select f.profile_id, f.ip_hash, count(*) over (partition by f.ip_hash) as accounts
           from first_sign_in f
           where f.ip_hash is not null
         )
         select
           sh.ip_hash,
           p.id,
           p.full_name,
           p.slug,
           p.account_status::text as account_status,
           p.created_at,
           exists (
             select 1 from public.user_roles ur where ur.user_id = p.id and ur.role::text = 'administrator'
           ) as is_administrator
         from shared sh
         join public.profiles p on p.id = sh.profile_id
         where sh.accounts >= 2
         order by p.created_at desc, p.id
         limit $3`,
        [(options.now ?? new Date()).toISOString(), LINKED_ACCOUNTS_LOOKBACK_DAYS, MAX_ROWS],
      )

      return groupLinkedAccounts(rows.flatMap((row): Row[] => {
        const status = String(row.account_status) as AdminUserStatus
        if (!STATUSES.includes(status)) return []
        const createdAt = iso(row.created_at)
        return [{
          ipHash: String(row.ip_hash),
          createdMs: Date.parse(createdAt),
          account: {
            id: String(row.id),
            fullName: String(row.full_name ?? ''),
            slug: row.slug ? String(row.slug) : null,
            status,
            isAdministrator: row.is_administrator === true,
            createdAt,
          },
        }]
      }), options.windowHours)
    },
  }
}

export const linkedAccountsRepository = createLinkedAccountsRepository()
