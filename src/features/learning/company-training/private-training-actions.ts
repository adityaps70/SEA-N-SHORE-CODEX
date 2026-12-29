'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { privateTrainingRepository, StaffOnlyError } from './private-training-repository'
import { staffOnlyRefusalMessage } from './private-training-rules'

/**
 * Private training (29 Dec 2026): the "Staff only" switch on an organization's course. The repository checks the
 * actor (an approved owner, administrator or learning manager of the course's organization) again in the write.
 */

export type StaffOnlyActionResult = { ok: true; staffOnly: boolean; message: string } | { ok: false; error: string }

const input = z.object({ courseId: z.string().uuid(), staffOnly: z.boolean() })

export async function setCourseStaffOnly(courseId: string, staffOnly: boolean): Promise<StaffOnlyActionResult> {
  const parsed = input.safeParse({ courseId, staffOnly })
  if (!parsed.success) return { ok: false, error: 'This course is no longer available.' }
  try {
    const user = await requireAwsUser()
    await privateTrainingRepository.setStaffOnly(user.id, parsed.data.courseId, parsed.data.staffOnly)
    try {
      revalidatePath(`/learn/studio/courses/${parsed.data.courseId}/edit`)
      revalidatePath('/learn')
    } catch {
      // Best effort.
    }
    return {
      ok: true,
      staffOnly: parsed.data.staffOnly,
      message: parsed.data.staffOnly
        ? 'This course is now for your staff only. It no longer shows in the catalogue, search or your organization page.'
        : 'This course is no longer staff only. Once published, anyone can find it.',
    }
  } catch (error) {
    if (error instanceof StaffOnlyError) {
      if (error.code === 'course_not_found') return { ok: false, error: 'Only your organization’s training managers can change this setting.' }
      return { ok: false, error: staffOnlyRefusalMessage(error.code, error.names) }
    }
    return { ok: false, error: 'We could not save this setting. Please try again.' }
  }
}
