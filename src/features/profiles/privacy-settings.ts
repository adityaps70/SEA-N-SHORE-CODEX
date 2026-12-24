import { query } from '@/lib/db/client'
import { CONNECTIONS_VISIBILITIES, MESSAGE_PERMISSIONS } from './privacy-choices'
import { canBeOpenToRecruiters, isPrivacyPreferenceKey, privacyPreferences, type PrivacyChoiceKey } from './privacy-preferences'

/**
 * Settings › Privacy, saving one setting for a member the caller has already identified: the website from its cookie
 * session (features/profiles/privacy-actions.ts), the app from its bearer token (features/mobile-api/privacy.ts).
 * Nothing here reads a session.
 */
export type PrivacyActionResult = { ok: true; value: boolean } | { ok: false; error: string }
export type PrivacyChoiceActionResult = { ok: true } | { ok: false; error: string }

export const PRIVACY_SAVE_FAILED = 'We could not save this setting. Please try again.'
export const UNKNOWN_PRIVACY_SETTING = 'Unknown setting.'
export const OPEN_TO_RECRUITERS_PERSONAS_ONLY = 'This setting is for seafarers and shore professionals.'

async function personaOf(profileId: string) {
  const rows = await query(`select persona from public.profiles where id = $1`, [profileId])
  return rows[0]?.persona as string | null
}

/** One switch ("Show me in People you may know", "Let recruiters find me…", "Let search engines show my profile"). */
export async function savePrivacyPreferenceFor(profileId: string, key: string, value: unknown): Promise<PrivacyActionResult> {
  if (!isPrivacyPreferenceKey(key) || typeof value !== 'boolean') return { ok: false, error: UNKNOWN_PRIVACY_SETTING }
  try {
    if (key === 'openToRecruiters' && value && !canBeOpenToRecruiters(await personaOf(profileId))) {
      return { ok: false, error: OPEN_TO_RECRUITERS_PERSONAS_ONLY }
    }
    await privacyPreferences.set(profileId, key, value)
    return { ok: true, value }
  } catch {
    return { ok: false, error: PRIVACY_SAVE_FAILED }
  }
}

export function isValidPrivacyChoice(key: unknown, value: unknown) {
  if (typeof value !== 'string') return false
  return key === 'messagePermission'
    ? (MESSAGE_PERMISSIONS as readonly string[]).includes(value)
    : key === 'connectionsVisibility' && (CONNECTIONS_VISIBILITIES as readonly string[]).includes(value)
}

/** "Who can message me" or "Who can see my connections" (validated here, enforced where read). */
export async function savePrivacyChoiceFor(profileId: string, key: string, value: unknown): Promise<PrivacyChoiceActionResult> {
  if (!isValidPrivacyChoice(key, value)) return { ok: false, error: UNKNOWN_PRIVACY_SETTING }
  try {
    await privacyPreferences.setChoice(profileId, key as PrivacyChoiceKey, value as never)
    return { ok: true }
  } catch {
    return { ok: false, error: PRIVACY_SAVE_FAILED }
  }
}
