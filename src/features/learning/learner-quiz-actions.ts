'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import {
  learnerQuizRepository,
  type LearnerQuizAttemptResult,
  type LearnerQuizSession,
} from './learner-quiz-repository'
import { quizAnswersSchema, quizErrorMessage as quizError } from './learner-quiz-rules'

const slugSchema = z.string().min(1).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const lessonIdSchema = z.string().uuid()
const submissionKeySchema = z.string().uuid()
const sessionIdSchema = z.string().uuid()

type QuizAnswers = z.infer<typeof quizAnswersSchema>

type SubmitLearningQuizActionResult =
  | ({ ok: true } & LearnerQuizAttemptResult)
  | { ok: false; error: string; limitReached?: boolean }

type SubmissionUuid = `${string}-${string}-${string}-${string}-${string}`

function refresh(slug: string) {
  revalidatePath('/learn/my-learning')
  revalidatePath(`/learn/courses/${slug}/learn`)
}

export async function submitLearningQuiz(
  slug: string,
  lessonId: string,
  answers: QuizAnswers,
  submissionKey: string,
  sessionId?: string | null,
): Promise<SubmitLearningQuizActionResult> {
  const parsedSlug = slugSchema.safeParse(slug)
  const parsedLessonId = lessonIdSchema.safeParse(lessonId)
  const parsedAnswers = quizAnswersSchema.safeParse(answers)
  const parsedSubmissionKey = submissionKeySchema.safeParse(submissionKey)
  const parsedSession = sessionId === undefined || sessionId === null ? null : sessionIdSchema.safeParse(sessionId)

  if (
    !parsedSlug.success || !parsedLessonId.success || !parsedAnswers.success || !parsedSubmissionKey.success
    || (parsedSession !== null && !parsedSession.success)
    // A plain quiz is submitted with every answer; a started attempt may be submitted with none (time up).
    || (parsedSession === null && parsedAnswers.data.length === 0)
  ) {
    return { ok: false, error: 'Invalid quiz submission.' }
  }

  try {
    const user = await requireAwsUser()
    const args = [
      user.id,
      parsedSlug.data,
      parsedLessonId.data,
      parsedAnswers.data,
      parsedSubmissionKey.data as SubmissionUuid,
    ] as const
    const result = parsedSession?.success
      ? await learnerQuizRepository.submitQuizAttempt(...args, parsedSession.data)
      : await learnerQuizRepository.submitQuizAttempt(...args)

    refresh(parsedSlug.data)

    return { ok: true, ...result }
  } catch (error) {
    return {
      ok: false,
      error: quizError(error),
      ...(error instanceof Error && error.message === 'learning_attempt_limit_reached' ? { limitReached: true } : {}),
    }
  }
}

/** Starts (or resumes) a timed, shuffled or drawn attempt; the server fixes its questions and deadline. */
export async function startLearningQuiz(
  slug: string,
  lessonId: string,
): Promise<{ ok: true; session: LearnerQuizSession } | { ok: false; error: string; limitReached?: boolean }> {
  const parsedSlug = slugSchema.safeParse(slug)
  const parsedLessonId = lessonIdSchema.safeParse(lessonId)
  if (!parsedSlug.success || !parsedLessonId.success) return { ok: false, error: 'Invalid quiz request.' }
  try {
    const user = await requireAwsUser()
    const session = await learnerQuizRepository.startQuizAttempt(user.id, parsedSlug.data, parsedLessonId.data)
    refresh(parsedSlug.data)
    return { ok: true, session }
  } catch (error) {
    if (error instanceof Error && error.message === 'learning_attempt_limit_reached') {
      return { ok: false, error: 'You have used all your attempts for this quiz.', limitReached: true }
    }
    if (error instanceof Error && error.message === 'quiz_already_passed') {
      return { ok: false, error: 'You have already passed this quiz.' }
    }
    const message = quizError(error)
    return { ok: false, error: message === 'We could not submit this quiz. Please try again.' ? 'We could not start this quiz. Please try again.' : message }
  }
}

/** Saves answers to a started attempt as the learner goes. After the deadline the server submits instead. */
export async function saveLearningQuizAnswers(
  slug: string,
  lessonId: string,
  sessionId: string,
  answers: QuizAnswers,
): Promise<{ ok: true; savedAt: string } | ({ ok: true; timeUp: true } & LearnerQuizAttemptResult) | { ok: false; error: string }> {
  const parsedSlug = slugSchema.safeParse(slug)
  const parsedLessonId = lessonIdSchema.safeParse(lessonId)
  const parsedSession = sessionIdSchema.safeParse(sessionId)
  const parsedAnswers = quizAnswersSchema.safeParse(answers)
  if (!parsedSlug.success || !parsedLessonId.success || !parsedSession.success || !parsedAnswers.success) {
    return { ok: false, error: 'Invalid quiz answers.' }
  }
  try {
    const user = await requireAwsUser()
    const saved = await learnerQuizRepository.saveQuizAnswers(user.id, parsedSlug.data, parsedLessonId.data, parsedSession.data, parsedAnswers.data)
    if (saved.saved) return { ok: true, savedAt: saved.savedAt }
    refresh(parsedSlug.data)
    return { ok: true, timeUp: true, ...saved.result }
  } catch (error) {
    const message = quizError(error)
    return { ok: false, error: message === 'We could not submit this quiz. Please try again.' ? 'Your answers could not be saved. Check your connection; they are saved again with your next answer.' : message }
  }
}
