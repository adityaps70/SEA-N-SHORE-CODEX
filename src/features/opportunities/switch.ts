import { cache } from 'react'
import { parseSiteSetting, type OpportunitiesMode } from '@/features/site-settings/schemas'
import { runtimeQuery, type Query } from './db'

/**
 * The section's switch (site setting "opportunities": off, admins, on), read together with whether migration 0129 has
 * run and whether this member is a platform administrator. Off when anything cannot be read, so code deployed before
 * the migration shows nothing and refuses everything.
 */
export type OpportunitiesSwitch = { mode: OpportunitiesMode; administrator: boolean; open: boolean }

const CLOSED: OpportunitiesSwitch = { mode: 'off', administrator: false, open: false }

export async function readOpportunitiesSwitch(query: Query, profileId: string): Promise<OpportunitiesSwitch> {
  try {
    // 0129 runs in one transaction, so its last table stands for all of them.
    const rows = await query(
      `select (select value from public.site_settings where key = 'opportunities') as setting,
              to_regclass('public.opportunity_reports') is not null as ready,
              exists (select 1 from public.user_roles ur where ur.user_id = $1 and ur.role::text = 'administrator') as administrator`,
      [profileId],
    )
    const row = rows[0]
    if (!row || row.ready !== true) return CLOSED
    const stored = typeof row.setting === 'string' ? JSON.parse(row.setting) as unknown : row.setting
    const { mode } = parseSiteSetting('opportunities', stored ?? undefined)
    const administrator = row.administrator === true
    return { mode, administrator, open: mode === 'on' || (mode === 'admins' && administrator) }
  } catch (error) {
    console.error('[opportunities_switch_unreadable]', { code: (error as { code?: string } | null)?.code ?? null })
    return CLOSED
  }
}

/** Once per page render and member; actions (outside a render) read fresh. */
export const getOpportunitiesSwitch = cache((profileId: string) => readOpportunitiesSwitch(runtimeQuery, profileId))

export async function opportunitiesOpenFor(profileId: string): Promise<boolean> {
  return (await getOpportunitiesSwitch(profileId)).open
}
