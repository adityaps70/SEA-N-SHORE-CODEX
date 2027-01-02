'use server'

import { revalidatePath } from 'next/cache'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { FoundingBadgeNotHeldError, setFoundingBadgeHidden } from './founding-badge-repository'

export type FoundingBadgeActionResult = { ok: true; hidden: boolean } | { ok: false; error: string }

/** Plan & billing: a Founding Member shows or hides their own badge (owner, 28 Dec 2026). */
export async function setFoundingBadgeHiddenAction(hidden: unknown): Promise<FoundingBadgeActionResult> {
  if (typeof hidden !== 'boolean') return { ok: false, error: 'Choose show or hide.' }
  const user = await requireAwsUser()
  try {
    const state = await setFoundingBadgeHidden(user.id, hidden)
    revalidatePath('/settings/billing')
    revalidatePath('/profile')
    return { ok: true, hidden: state.hidden }
  } catch (error) {
    if (error instanceof FoundingBadgeNotHeldError) return { ok: false, error: error.message }
    console.error('founding_badge_visibility_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'Your choice could not be saved. Try again.' }
  }
}
