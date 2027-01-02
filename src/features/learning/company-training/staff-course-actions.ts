'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { StaffCourseError, staffCourseRefusalMessage, staffCoursesRepository } from './staff-courses-repository'
import { trainingRepository } from './training-repository'

/**
 * Private training (29 Dec 2026), the member's side on the website: accept consent v2 once, and start a staff-only
 * course. The repository checks the member against the staff list and the organization's private training again.
 */

export type StaffCourseActionResult = { ok: true; message: string; href?: string } | { ok: false; error: string }

const uuid = z.string().uuid()

function refresh(paths: string[]) {
  for (const path of paths) {
    try {
      revalidatePath(path)
    } catch {
      // Best effort.
    }
  }
}

export async function acceptStaffConsentAction(companyId: string): Promise<StaffCourseActionResult> {
  if (!uuid.safeParse(companyId).success) return { ok: false, error: staffCourseRefusalMessage('staff_member_not_found') }
  try {
    const user = await requireAwsUser()
    await staffCoursesRepository.acceptNewConsent(user.id, companyId)
    const slug = await trainingRepository.companySlug(companyId).catch(() => null)
    refresh(['/learn/my-learning', '/learn', ...(slug ? [`/organizations/${slug}/training`] : [])])
    return { ok: true, message: 'Thank you. You can open its staff courses now.' }
  } catch (error) {
    if (error instanceof StaffCourseError) return { ok: false, error: staffCourseRefusalMessage(error.code) }
    return { ok: false, error: 'We could not save your answer. Please try again.' }
  }
}

export async function startStaffCourseAction(courseId: string): Promise<StaffCourseActionResult> {
  if (!uuid.safeParse(courseId).success) return { ok: false, error: staffCourseRefusalMessage('staff_course_not_found') }
  try {
    const user = await requireAwsUser()
    const started = await staffCoursesRepository.startStaffCourse(user.id, courseId)
    refresh(['/learn/my-learning'])
    return { ok: true, message: started.alreadyEnrolled ? 'Opening the course…' : 'Course added to My Learning.', href: `/learn/courses/${started.slug}/learn` }
  } catch (error) {
    if (error instanceof StaffCourseError) return { ok: false, error: staffCourseRefusalMessage(error.code) }
    return { ok: false, error: 'We could not open this course. Please try again.' }
  }
}
