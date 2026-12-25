import { cache } from 'react'
import { parseSiteSetting, type OpportunitiesMode } from '@/features/site-settings/schemas'
import { createSharedCache } from '@/lib/server/shared-cache'
import { runtimeQuery, type Query } from './db'

/**
 * The section's switch: the site setting "opportunities" (off, admins, on), and off while migration 0129 has not run.
 * Off when anything cannot be read, so code deployed before the migration shows nothing and refuses everything.
 *
 * Pages and the menu read it through a short shared cache; actions and document links read it fresh.
 */

/** The same for every member. Throws when it cannot be read, so a failure is never kept. */
async function loadMode(query: Query): Promise<OpportunitiesMode> {
  // 0129 runs in one transaction, so its last table stands for all of them.
  const [row] = await query(
    `select (select value from public.site_settings where key = 'opportunities') as setting,
            to_regclass('public.opportunity_reports') is not null as ready`,
  )
  if (row?.ready !== true) return 'off'
  const stored = typeof row.setting === 'string' ? JSON.parse(row.setting) as unknown : row.setting
  return parseSiteSetting('opportunities', stored ?? undefined).mode
}

/** The administrator role is asked for only while the section is being tested ("admins"). */
async function openFor(query: Query, profileId: string, mode: OpportunitiesMode): Promise<boolean> {
  if (mode !== 'admins') return mode === 'on'
  const rows = await query(`select 1 from public.user_roles ur where ur.user_id = $1 and ur.role::text = 'administrator'`, [profileId])
  return rows.length > 0
}

async function offWhenUnreadable<T>(read: () => Promise<T>, off: T): Promise<T> {
  try {
    return await read()
  } catch (error) {
    console.error('[opportunities_switch_unreadable]', { code: (error as { code?: string } | null)?.code ?? null })
    return off
  }
}

/** The mode, read fresh. */
export const readOpportunitiesMode = (query: Query) => offWhenUnreadable<OpportunitiesMode>(() => loadMode(query), 'off')

/** For actions and document links: read fresh, so switching the section off stops them at once. */
export const opportunitiesOpenNow = (profileId: string, query: Query = runtimeQuery) =>
  offWhenUnreadable(async () => openFor(query, profileId, await loadMode(query)), false)

/**
 * The mode on this web task, kept 30 s: every signed-in page asks for it. Cleared on this task when an administrator
 * saves the setting (site-settings/admin-actions.ts); other tasks catch up within 30 s.
 */
export const opportunitiesModeCache = createSharedCache<OpportunitiesMode>({ name: 'opportunities_mode', ttlMs: 30_000, maxEntries: 1 })

/** For pages and the menu, once per page render and member. */
export const opportunitiesOpenFor = cache((profileId: string) => offWhenUnreadable(
  async () => openFor(runtimeQuery, profileId, await opportunitiesModeCache.get('all', () => loadMode(runtimeQuery))),
  false,
))
