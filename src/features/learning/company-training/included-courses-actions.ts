'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { includedCoursesRepository } from './included-courses-repository'
import { INCLUDED_ASSIGN_MAX, INCLUDED_REMOVED_MESSAGE, IncludedCourseError, includedGivenMessage, includedRefusalMessage } from './included-courses-rules'
import { companyTrainingErrorMessage } from './member-answers'
import { trainingRepository } from './training-repository'

/**
 * Private training, our own public courses free for staff (owner, 30 Dec 2026): a training manager gives one of Sea N
 * Shore's courses to staff from the staff list, or takes it back. The repository checks the actor (an approved owner,
 * administrator or learning manager of a verified, open organization) and the plan again inside every write. Free
 * seats only: nothing here starts a payment.
 */

export type IncludedActionResult = { ok: true; message: string } | { ok: false; error: string }

const uuid = z.string().uuid()

async function refresh(companyId: string) {
  const slug = await trainingRepository.companySlug(companyId).catch(() => null)
  for (const path of [slug ? `/organizations/${slug}/training` : null, '/learn/my-learning'].filter(Boolean) as string[]) {
    try {
      revalidatePath(path)
    } catch {
      // Best effort.
    }
  }
}

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof IncludedCourseError) return includedRefusalMessage(error.code)
  return companyTrainingErrorMessage(error, fallback)
}

export async function giveIncludedCourseAction(companyId: string, input: { courseId: string; profileIds: string[]; batchId?: string | null }): Promise<IncludedActionResult> {
  const parsed = z.object({
    courseId: z.string().uuid(),
    profileIds: z.array(z.string().uuid()).min(1).max(INCLUDED_ASSIGN_MAX),
    batchId: z.string().uuid().nullable().optional(),
  }).safeParse(input)
  if (!uuid.safeParse(companyId).success) return { ok: false, error: 'We could not find this organization.' }
  if (!parsed.success) return { ok: false, error: 'Choose a course and at least one staff member.' }
  try {
    const user = await requireAwsUser()
    const outcomes = await includedCoursesRepository.assign({ actorId: user.id }, companyId, {
      courseId: parsed.data.courseId,
      profileIds: parsed.data.profileIds,
      batchId: parsed.data.batchId ?? null,
    })
    await refresh(companyId)
    const given = outcomes.filter((outcome) => outcome.ok && !outcome.alreadyHad).length
    const alreadyHad = outcomes.filter((outcome) => outcome.ok && outcome.alreadyHad).length
    const refused = outcomes.flatMap((outcome) => (outcome.ok ? [] : [includedRefusalMessage(outcome.code)]))
    if (!given && !alreadyHad) return { ok: false, error: refused[0] ?? 'Nobody was given the course.' }
    return { ok: true, message: includedGivenMessage({ given, alreadyHad, refused }) }
  } catch (error) {
    return { ok: false, error: errorMessage(error, 'We could not give this course. Please try again.') }
  }
}

export async function removeIncludedCourseAction(companyId: string, seatId: string): Promise<IncludedActionResult> {
  if (!uuid.safeParse(companyId).success || !uuid.safeParse(seatId).success) return { ok: false, error: includedRefusalMessage('included_seat_not_found') }
  try {
    const user = await requireAwsUser()
    await includedCoursesRepository.unassign({ actorId: user.id }, companyId, seatId)
    await refresh(companyId)
    return { ok: true, message: INCLUDED_REMOVED_MESSAGE }
  } catch (error) {
    return { ok: false, error: errorMessage(error, 'We could not remove this course. Please try again.') }
  }
}
