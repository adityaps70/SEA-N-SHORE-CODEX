import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'

/**
 * Auto-pay free trials (owner, 10 Dec), Admin › Billing: the accounts behind the early-access lists of the
 * plan_trials_2027 site setting. Server only. Names are for the admin page; the setting and its audit entries hold ids
 * only.
 */

type Row = QueryResultRow & Record<string, unknown>
type Query = (text: string, values?: readonly unknown[]) => Promise<Row[]>

export type EarlyAccessKind = 'profile' | 'company'

export type EarlyAccessAccount = {
  kind: EarlyAccessKind
  id: string
  /** null: no member or organization has this id any more. */
  name: string | null
}

function name(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : 'No name'
}

export function createTrialAdminRepository(input: { query?: Query } = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery<Row>(text, values))

  /** The member or organization with this id, with its display name; null when there is none. */
  async function findAccount(kind: EarlyAccessKind, id: string): Promise<EarlyAccessAccount | null> {
    const rows = kind === 'profile'
      ? await queryRows(`select id, full_name as name from public.profiles where id = $1::uuid limit 1`, [id])
      : await queryRows(`select id, name from public.companies where id = $1::uuid limit 1`, [id])
    return rows[0] ? { kind, id: String(rows[0].id), name: name(rows[0].name) } : null
  }

  /** Each listed id with its current name, in list order (name null when the account no longer exists). */
  async function describeAccounts(ids: { profileIds: readonly string[]; companyIds: readonly string[] }): Promise<EarlyAccessAccount[]> {
    const [profiles, companies] = await Promise.all([
      ids.profileIds.length
        ? queryRows(`select id, full_name as name from public.profiles where id = any($1::uuid[])`, [[...ids.profileIds]])
        : Promise.resolve([] as Row[]),
      ids.companyIds.length
        ? queryRows(`select id, name from public.companies where id = any($1::uuid[])`, [[...ids.companyIds]])
        : Promise.resolve([] as Row[]),
    ])
    const names = (rows: Row[]) => new Map(rows.map((row) => [String(row.id).toLowerCase(), name(row.name)]))
    const profileNames = names(profiles)
    const companyNames = names(companies)
    return [
      ...ids.profileIds.map((id) => ({ kind: 'profile' as const, id, name: profileNames.get(id.toLowerCase()) ?? null })),
      ...ids.companyIds.map((id) => ({ kind: 'company' as const, id, name: companyNames.get(id.toLowerCase()) ?? null })),
    ]
  }

  /**
   * Owner (31 Dec): can the database hold a trial checkout charged by our billing job at the full price? Migration 0115's
   * subscription_checkouts_coupon_discount_check allows charge_mode 'merchant' only with a 1–99% coupon discount, so
   * the trial fallback (plan_trials_2027.merchantChargedTrials) may be switched on only once a migration has added a
   * branch for a trial checkout ('merchant', no discount, trial_until set). Read from the constraint itself, so the
   * switch can never be turned on before that migration is applied.
   */
  async function merchantTrialsReady(): Promise<boolean> {
    const rows = await queryRows(
      `select pg_get_constraintdef(oid) as definition from pg_constraint
       where conname = 'subscription_checkouts_coupon_discount_check' and conrelid = 'public.subscription_checkouts'::regclass`,
    )
    const definition = typeof rows[0]?.definition === 'string' ? rows[0].definition : null
    return merchantTrialConstraintAllows(definition)
  }

  return { findAccount, describeAccounts, merchantTrialsReady }
}

/**
 * Owner (31 Dec): true when the checkout constraint (its pg_get_constraintdef text) lets a 'merchant' trial checkout have
 * no coupon discount: a branch with trial_until IS NOT NULL. A missing constraint counts as not ready (unexpected
 * schema: refuse, never guess).
 */
export function merchantTrialConstraintAllows(definition: string | null) {
  return Boolean(definition && /trial_until\s+IS\s+NOT\s+NULL/i.test(definition))
}

export type TrialAdminRepository = ReturnType<typeof createTrialAdminRepository>

export const trialAdminRepository = createTrialAdminRepository()
