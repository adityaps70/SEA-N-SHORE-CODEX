'use server'

import { revalidatePath } from 'next/cache'
import { requireAwsUser } from '@/features/auth/aws-queries'
import {
  isValidPrivacyChoice,
  PRIVACY_SAVE_FAILED,
  savePrivacyChoiceFor,
  savePrivacyPreferenceFor,
  UNKNOWN_PRIVACY_SETTING,
  type PrivacyActionResult,
  type PrivacyChoiceActionResult,
} from './privacy-settings'
import { isPrivacyPreferenceKey } from './privacy-preferences'

export type { PrivacyActionResult, PrivacyChoiceActionResult } from './privacy-settings'

/** Settings › Privacy: saves one switch as soon as it changes. */
export async function setPrivacyPreference(key: string, value: boolean): Promise<PrivacyActionResult> {
  // Round H (H5): "Let search engines show my profile" (allowSearchIndexing) saves through here too.
  if (!isPrivacyPreferenceKey(key) || typeof value !== 'boolean') {
    return { ok: false, error: UNKNOWN_PRIVACY_SETTING }
  }
  let user
  try {
    user = await requireAwsUser()
  } catch {
    return { ok: false, error: PRIVACY_SAVE_FAILED }
  }
  // The same save the app uses (features/profiles/privacy-settings.ts).
  const result = await savePrivacyPreferenceFor(user.id, key, value)
  if (!result.ok) return result
  try {
    revalidatePath('/settings/privacy')
  } catch {
    return { ok: false, error: PRIVACY_SAVE_FAILED }
  }
  return result
}

/** Round H (H2): saves "Who can message me" or "Who can see my connections" (validated here, enforced where read). */
export async function setPrivacyChoice(key: string, value: string): Promise<PrivacyChoiceActionResult> {
  if (!isValidPrivacyChoice(key, value)) return { ok: false, error: UNKNOWN_PRIVACY_SETTING }
  let user
  try {
    user = await requireAwsUser()
  } catch {
    return { ok: false, error: PRIVACY_SAVE_FAILED }
  }
  const result = await savePrivacyChoiceFor(user.id, key, value)
  if (!result.ok) return result
  try {
    revalidatePath('/settings/privacy')
  } catch {
    return { ok: false, error: PRIVACY_SAVE_FAILED }
  }
  return result
}
