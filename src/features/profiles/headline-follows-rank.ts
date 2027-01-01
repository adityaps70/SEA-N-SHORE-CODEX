import type { QueryResultRow } from 'pg'
import { cadetStageLabel, roleDisplayLabel } from '@/features/roles/taxonomy'
import { PERSONAS, PERSONA_LABELS, type Persona } from './persona'

/**
 * Owner 26 Dec: a headline Sea N Shore set from the member's rank follows the rank shown next to their name.
 *
 * Onboarding fills an empty headline with the rank (schemas.ts → persona.ts defaultHeadlineForPersona: a seafarer's
 * rank text) or the picked role (onboarding-activation.ts withRoleHeadline: the role label). There is no column that
 * records this, so a headline counts as set from the rank only when it is exactly the old rank as it was shown
 * (roleDisplayLabel, as posts show it) or exactly the saved rank text: what onboarding wrote. Anything else, including
 * a headline the member changed in the same save, is the member's own and is never touched.
 *
 * When the rank changes, such a headline becomes the new rank. When the rank is removed, it becomes what onboarding
 * gives a member of that profile type without a rank (a trainer's specialization, else the occupation or cadet stage,
 * else the profile type label). A profile from before profile types never had a generated headline: left as it is.
 */
export type RankHeadlineState = {
  headline: string | null
  persona: Persona | null
  specialization: string | null
  roleKey: string | null
  roleOtherText: string | null
  occupationText: string | null
  cadetStageKey: string | null
  /** maritime_profiles.rank: the saved rank text. */
  rankText: string | null
}

type RowsQuery = (text: string, values: readonly unknown[]) => Promise<QueryResultRow[]>

/** Locks the profile row (the save runs in one transaction) and reads what the headline rule needs. */
export const RANK_HEADLINE_STATE_SQL = `select p.headline, p.persona, p.specialization, p.role_key, p.role_other_text,
       p.occupation_text, p.cadet_stage_key, mp.rank
  from public.profiles p
  left join public.maritime_profiles mp on mp.user_id = p.id
  where p.id = $1
  for update of p`

/** Sets the headline only while it is still the one the rule was decided on. */
export const FOLLOW_RANK_HEADLINE_SQL = `update public.profiles
   set headline = $2,
       updated_at = now()
   where id = $1
     and headline is not distinct from $3`

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function trimmed(value: string | null | undefined): string {
  return value?.trim() ?? ''
}

export function rankHeadlineStateFromRow(row: QueryResultRow | undefined): RankHeadlineState | null {
  if (!row) return null
  return {
    headline: text(row.headline),
    persona: PERSONAS.find((persona) => persona === row.persona) ?? null,
    specialization: text(row.specialization),
    roleKey: text(row.role_key),
    roleOtherText: text(row.role_other_text),
    occupationText: text(row.occupation_text),
    cadetStageKey: text(row.cadet_stage_key),
    rankText: text(row.rank),
  }
}

/** The rank shown next to the member's name, as posts and profiles show it (features/profiles/mappers.ts). */
export function shownRank(state: RankHeadlineState): string | null {
  return roleDisplayLabel({ roleKey: state.roleKey, otherText: state.roleOtherText, legacyText: state.rankText })
}

/** What onboarding gives a member of this profile type without a rank; null for a profile without a type. */
function headlineWithoutRank(state: RankHeadlineState): string | null {
  const persona = state.persona
  if (!persona) return null
  if (persona === 'trainer_instructor' && trimmed(state.specialization)) return trimmed(state.specialization).slice(0, 160)
  return trimmed(state.occupationText) || cadetStageLabel(state.cadetStageKey) || PERSONA_LABELS[persona]
}

/**
 * The headline after a save that changed or removed the rank, or null to leave it as it is. `before` is read at the
 * start of the save, `after` once everything else is written.
 */
export function headlineFollowingRank(before: RankHeadlineState | null, after: RankHeadlineState | null): string | null {
  if (!before || !after) return null
  const headline = trimmed(before.headline)
  // Changed in this save, or never set: the member's own.
  if (!headline || (after.headline ?? null) !== (before.headline ?? null)) return null

  const oldRank = trimmed(shownRank(before))
  const newRank = trimmed(shownRank(after))
  if (!oldRank || oldRank === newRank) return null
  // Set from the rank only when it is exactly the old rank as shown, or exactly the saved rank text.
  if (headline !== oldRank && headline !== trimmed(before.rankText)) return null

  const next = newRank ? newRank.slice(0, 160) : headlineWithoutRank(after)
  return next && next !== headline ? next : null
}

export async function readRankHeadlineState(query: RowsQuery, profileId: string): Promise<RankHeadlineState | null> {
  const rows = await query(RANK_HEADLINE_STATE_SQL, [profileId])
  return rankHeadlineStateFromRow(rows?.[0])
}

/** Run inside the save's transaction, after its writes: updates a headline set from the old rank. */
export async function followRankInHeadline(query: RowsQuery, profileId: string, before: RankHeadlineState | null) {
  if (!before) return
  const after = await readRankHeadlineState(query, profileId)
  const next = headlineFollowingRank(before, after)
  if (next) await query(FOLLOW_RANK_HEADLINE_SQL, [profileId, next, before.headline])
}
