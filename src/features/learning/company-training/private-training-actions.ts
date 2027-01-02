'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { privateTrainingRepository, StaffOnlyError } from './private-training-repository'
import { staffOnlyRefusalMessage, type CourseAudience } from './private-training-rules'

/**
 * Private training (29 Dec 2026): the "Staff only" setting on an organization's course, which is the answer to "Who is
 * this course for?". The repository checks the actor (an approved owner, administrator or learning manager of the
 * course's organization) again in the write.
 */

export type StaffOnlyActionResult =
  | { ok: true; staffOnly: boolean; audience: CourseAudience; publicReviewRequested: boolean; message: string }
  | { ok: false; error: string }

export type PublicReviewCancelResult = { ok: true; message: string } | { ok: false; error: string }

const input = z.object({ courseId: z.string().uuid(), audience: z.enum(['staff', 'everyone']) })

function refresh(courseId: string) {
  try {
    revalidatePath(`/learn/studio/courses/${courseId}/edit`)
    revalidatePath('/learn/studio')
    revalidatePath('/learn')
    revalidatePath('/admin/learning/courses')
  } catch {
    // Best effort.
  }
}

function refusal(error: unknown) {
  if (error instanceof StaffOnlyError) {
    if (error.code === 'course_not_found') return 'Only your organization’s training managers can change this setting.'
    return staffOnlyRefusalMessage(error.code, error.names)
  }
  return 'We could not save this setting. Please try again.'
}

/** Answers "Who is this course for?". Making a published staff-only course public asks Sea N Shore's review instead. */
export async function setCourseAudience(courseId: string, audience: CourseAudience): Promise<StaffOnlyActionResult> {
  const parsed = input.safeParse({ courseId, audience })
  if (!parsed.success) return { ok: false, error: 'This course is no longer available.' }
  try {
    const user = await requireAwsUser()
    const result = await privateTrainingRepository.setCourseAudience(user.id, parsed.data.courseId, parsed.data.audience)
    refresh(parsed.data.courseId)
    if (result.publicReviewRequested) {
      return {
        ok: true,
        staffOnly: true,
        audience: 'staff',
        publicReviewRequested: true,
        message: 'Sent to Sea N Shore. This course stays staff only until Sea N Shore approves making it public.',
      }
    }
    const staffOnly = parsed.data.audience === 'staff'
    return {
      ok: true,
      staffOnly,
      audience: parsed.data.audience,
      publicReviewRequested: false,
      message: staffOnly
        ? 'This course is for your staff only. It doesn’t show in the catalogue, search or your organization page.'
        : 'This course is for everyone on Sea N Shore. Once published, anyone can find it.',
    }
  } catch (error) {
    return { ok: false, error: refusal(error) }
  }
}

/** The "Staff only" switch: the same as answering "Only our staff" (on) or "Everyone on Sea N Shore" (off). */
export async function setCourseStaffOnly(courseId: string, staffOnly: boolean): Promise<StaffOnlyActionResult> {
  return setCourseAudience(courseId, staffOnly ? 'staff' : 'everyone')
}

/** Withdraws a request to make a staff-only course public. The course stays staff only. */
export async function cancelCoursePublicReview(courseId: string): Promise<PublicReviewCancelResult> {
  const parsed = z.string().uuid().safeParse(courseId)
  if (!parsed.success) return { ok: false, error: 'This course is no longer available.' }
  try {
    const user = await requireAwsUser()
    await privateTrainingRepository.cancelPublicReview(user.id, parsed.data)
    refresh(parsed.data)
    return { ok: true, message: 'Request cancelled. This course stays staff only.' }
  } catch (error) {
    return { ok: false, error: refusal(error) }
  }
}
