import { query as databaseQuery } from '@/lib/db/client'
import { RANKING_AREAS, isRankingArea, isRankingMode, type RankingArea, type RankingMode } from './switch-areas'

/**
 * Round G: one switch per ranking area, in public.ranking_settings (migration 0083). Each is
 * 'off' (the old behaviour), 'admins' (platform administrators only) or 'everyone'. The app reads
 * the table at most every 30 s per task, so a change on Admin › Ranking applies within 30 s with no
 * deploy. A missing row, a missing table or a failed read all mean 'off'.
 */
export { RANKING_AREAS, RANKING_AREA_LABELS, RANKING_MODES, isRankingArea, isRankingMode } from './switch-areas'
export type { RankingArea, RankingMode } from './switch-areas'

export const RANKING_SETTINGS_TTL_MS = 30_000
const ADMIN_TTL_MS = 60_000

type Query = (text: string, values?: readonly unknown[]) => Promise<Array<Record<string, unknown>>>

export function createRankingSwitches(input: { query?: Query; now?: () => number } = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery(text, values))
  const now = input.now ?? Date.now
  let cached: { at: number; modes: Map<RankingArea, RankingMode> } | null = null
  let inFlight: Promise<Map<RankingArea, RankingMode>> | null = null
  const adminCache = new Map<string, { at: number; admin: boolean }>()

  async function loadModes(): Promise<Map<RankingArea, RankingMode>> {
    if (cached && now() - cached.at < RANKING_SETTINGS_TTL_MS) return cached.modes
    inFlight ??= (async () => {
      const modes = new Map<RankingArea, RankingMode>()
      try {
        const rows = await queryRows(
          `select key, mode from public.ranking_settings`,
        )
        for (const row of rows) {
          if (isRankingArea(row.key) && isRankingMode(row.mode)) modes.set(row.key, row.mode)
        }
      } catch {
        // Fail closed to the old behaviour; the next read tries again.
        return modes
      }
      cached = { at: now(), modes }
      return modes
    })().finally(() => { inFlight = null })
    return inFlight
  }

  async function modeFor(area: RankingArea): Promise<RankingMode> {
    return (await loadModes()).get(area) ?? 'off'
  }

  async function isAdministrator(profileId: string) {
    const hit = adminCache.get(profileId)
    if (hit && now() - hit.at < ADMIN_TTL_MS) return hit.admin
    let admin = false
    try {
      const rows = await queryRows(
        `select 1 from public.user_roles where user_id = $1 and role::text = 'administrator' limit 1`,
        [profileId],
      )
      admin = rows.length > 0
    } catch {
      admin = false
    }
    if (adminCache.size > 5000) adminCache.clear()
    adminCache.set(profileId, { at: now(), admin })
    return admin
  }

  /** Whether the new ranking for `area` applies to this member. */
  async function isEnabled(area: RankingArea, profileId: string | null | undefined): Promise<boolean> {
    const mode = await modeFor(area)
    if (mode === 'everyone') return true
    if (mode === 'off' || !profileId) return false
    return isAdministrator(profileId)
  }

  /**
   * Bug fix (Dec): which of these members the new ranking for `area` applies to, with one administrator lookup
   * for all of them (the recruiter's applicant list scores each applicant with the applicant's own matcher).
   */
  async function enabledAmong(area: RankingArea, profileIds: readonly string[]): Promise<Set<string>> {
    const ids = [...new Set(profileIds.filter(Boolean))]
    const mode = await modeFor(area)
    if (mode === 'everyone') return new Set(ids)
    if (mode === 'off' || !ids.length) return new Set()
    const enabled = new Set<string>()
    const unknown: string[] = []
    for (const id of ids) {
      const hit = adminCache.get(id)
      if (hit && now() - hit.at < ADMIN_TTL_MS) {
        if (hit.admin) enabled.add(id)
      } else {
        unknown.push(id)
      }
    }
    if (!unknown.length) return enabled
    let admins = new Set<string>()
    try {
      const rows = await queryRows(
        `select user_id from public.user_roles where user_id = any($1::uuid[]) and role::text = 'administrator'`,
        [unknown],
      )
      admins = new Set(rows.map((row) => String(row.user_id)))
    } catch {
      admins = new Set()
    }
    if (adminCache.size + unknown.length > 5000) adminCache.clear()
    for (const id of unknown) {
      adminCache.set(id, { at: now(), admin: admins.has(id) })
      if (admins.has(id)) enabled.add(id)
    }
    return enabled
  }

  async function listModes(): Promise<Record<RankingArea, RankingMode>> {
    const modes = await loadModes()
    return Object.fromEntries(RANKING_AREAS.map((area) => [area, modes.get(area) ?? 'off'])) as Record<RankingArea, RankingMode>
  }

  async function setMode(area: RankingArea, mode: RankingMode, actorId: string) {
    await queryRows(
      `insert into public.ranking_settings (key, mode, updated_at, updated_by)
       values ($1, $2, now(), $3)
       on conflict (key) do update set mode = excluded.mode, updated_at = now(), updated_by = excluded.updated_by`,
      [area, mode, actorId],
    )
    cached = null
  }

  return { isEnabled, enabledAmong, modeFor, listModes, setMode, isAdministrator, clear: () => { cached = null; adminCache.clear() } }
}

export const rankingSwitches = createRankingSwitches()
export const isRankingEnabled = rankingSwitches.isEnabled

/**
 * Bug fix (Dec): the jobs matcher each of these members sees on their own job pages ('v2' when the jobs switch
 * is on for them). The recruiter's applicant screens score each applicant with it, so both sides of an
 * application show the same match. A failed read means 'v1', as the switch's own fallback does.
 */
export async function memberJobsMatching(profileIds: readonly string[]): Promise<Map<string, 'v1' | 'v2'>> {
  const enabled = await rankingSwitches.enabledAmong('jobs', profileIds).catch(() => new Set<string>())
  return new Map(profileIds.map((id) => [id, enabled.has(id) ? 'v2' as const : 'v1' as const]))
}
