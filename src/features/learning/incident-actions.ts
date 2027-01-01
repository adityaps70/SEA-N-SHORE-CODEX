'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { userCan } from '@/features/access/server'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { incidentPath } from './course-categories'
import { enrollmentRepository } from './enrollment-repository'
import { incidentRepository } from './incident-repository'

const slugSchema = z.string().min(1).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)

export type StartIncidentQuizResult = { ok: true } | { ok: false; error: string }

/**
 * Incidents (owner, 26 Dec): starting an incident's quiz. There is no separate step: the existing free enrolment is
 * made underneath when it is missing (enrollmentRepository.enrollFreeCourse, the website's own), and it is silent: no
 * notice and no email (learning-notifications.ts notifyEnrolled skips incidents). An existing enrolment, its progress
 * and quiz results are kept as they are. The page then shows the quiz.
 */
export async function startIncidentQuiz(slug: string): Promise<StartIncidentQuizResult> {
  const parsed = slugSchema.safeParse(slug)
  if (!parsed.success) return { ok: false, error: 'This incident isn’t available.' }
  try {
    const user = await requireAwsUser()
    const incident = await incidentRepository.getPublishedIncident(parsed.data)
    if (!incident?.quiz) return { ok: false, error: 'This incident has no quiz yet.' }
    if (!await userCan(user.id, 'course.enroll')) return { ok: false, error: 'Your account can’t take quizzes right now.' }
    await enrollmentRepository.enrollFreeCourse(user.id, incident.course.id, null)
    revalidatePath(incidentPath(parsed.data))
    revalidatePath('/learn/my-learning')
    return { ok: true }
  } catch (error) {
    if (error instanceof Error && error.message === 'enrollment_revoked') {
      return { ok: false, error: 'Your access to this quiz has been removed. Please contact Sea N Shore support.' }
    }
    return { ok: false, error: 'We couldn’t open the quiz. Please try again.' }
  }
}
