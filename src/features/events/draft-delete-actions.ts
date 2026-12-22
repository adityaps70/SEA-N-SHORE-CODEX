'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { deleteMediaObject } from '@/lib/aws/storage'
import type { CalendarActionResult } from './calendar-types'
import { EVENT_DRAFT_DELETE_MESSAGES, EventDraftDeleteError, eventDraftDeleteRepository } from './draft-delete-repository'

const uuidSchema = z.string().uuid()

/** requireAwsUser's AwsAuthenticationRequiredError, matched by name so test doubles need not export it. */
function isSessionExpired(error: unknown) {
  return error instanceof Error && error.name === 'AwsAuthenticationRequiredError'
}

/**
 * Deletes a draft event for good (see draft-delete-repository for the rules). The banner file goes after the
 * commit, as account deletion and organization covers do; if that fails the event is still gone and the file stays.
 */
export async function deleteDraftEventAction(eventId: string): Promise<CalendarActionResult> {
  const id = uuidSchema.safeParse(eventId)
  if (!id.success) return { ok: false, error: 'Invalid event.' }
  try {
    const user = await requireAwsUser()
    const { bannerPath } = await eventDraftDeleteRepository.deleteDraftEvent(user.id, id.data)
    if (bannerPath) {
      await deleteMediaObject(bannerPath).catch((error: unknown) => {
        console.error('calendar_event_draft_banner_delete_failed', { message: error instanceof Error ? error.message : null })
      })
    }
    revalidatePath('/events/hosting')
    revalidatePath(`/events/${id.data}`)
    revalidatePath(`/events/${id.data}/edit`)
    return { ok: true }
  } catch (error) {
    if (error instanceof EventDraftDeleteError) return { ok: false, error: EVENT_DRAFT_DELETE_MESSAGES[error.code] }
    if (isSessionExpired(error)) return { ok: false, error: 'Your session has expired. Sign in again to delete this draft.' }
    console.error('calendar_event_draft_delete_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'Something went wrong. Please try again.' }
  }
}
