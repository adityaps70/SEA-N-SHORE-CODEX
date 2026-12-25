import { z } from 'zod'
import { QUESTION_LIMITS, QUIZ_LIMITS } from './quiz-model'

/**
 * A learner's quiz answers and the words shown when a quiz is refused: shared by the website's quiz actions and the
 * app's quiz routes (features/mobile-api/learn-work.ts), so both check and answer the same way.
 */
export const quizAnswersSchema = z.array(z.object({
  questionId: z.string().uuid(),
  optionId: z.string().uuid().optional(),
  optionIds: z.array(z.string().uuid()).max(QUESTION_LIMITS.options).optional(),
  text: z.string().max(QUESTION_LIMITS.textResponse).optional(),
})).max(QUIZ_LIMITS.questions)

export const QUIZ_SUBMIT_FAILED = 'We could not submit this quiz. Please try again.'

export function quizErrorMessage(error: unknown) {
  if (error instanceof Error) {
    if (error.message === 'quiz_not_accessible') {
      return 'This quiz is not available in your learning enrollment.'
    }
    if (error.message === 'quiz_answers_invalid') {
      return 'Please answer every quiz question with a valid option.'
    }
    if (error.message === 'quiz_not_ready') {
      return 'This quiz is not ready for assessment yet.'
    }
    if (error.message === 'learning_attempt_limit_reached') {
      return 'You have used all your attempts for this quiz, so this answer was not submitted.'
    }
    if (error.message === 'quiz_awaiting_grading') {
      return 'Your last attempt is awaiting grading by your trainer. You can try again once it is graded.'
    }
    if (error.message === 'quiz_session_closed') {
      return 'This attempt has already been submitted. Reload the page to see your result.'
    }
    if (error.message === 'quiz_already_passed') {
      return 'You have already passed this quiz, so this answer was not submitted.'
    }
    if (error.message === 'quiz_session_stale') {
      return 'Your trainer updated this quiz while you were answering. Reload the page to start again; this attempt is not counted.'
    }
    if (error.message === 'quiz_time_up') {
      return 'Time is up for this attempt, so these answers were not saved.'
    }
  }
  return QUIZ_SUBMIT_FAILED
}
