import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { REVIEW_BODY_MAX_LENGTH, type OwnCourseReview } from '@/features/learning/course-rating-repository'
import type { AssignmentSubmissionTarget, LearnerAssignmentState, VerifiedAssignmentAttachment } from '@/features/learning/learner-assignment-repository'
import { assignmentErrorMessage, assignmentFileSchema, assignmentSubmissionSchema } from '@/features/learning/learner-assignment-rules'
import type { LearnerQuiz, LearnerQuizAnswerInput, LearnerQuizAttemptResult, LearnerQuizSession } from '@/features/learning/learner-quiz-repository'
import { QUIZ_SUBMIT_FAILED, quizAnswersSchema, quizErrorMessage } from '@/features/learning/learner-quiz-rules'
import type { LearnerCourse } from '@/features/learning/learner-course-repository'
import type { MarketplaceCourse } from '@/features/learning/marketplace-repository'
import { moderationBlockMessage } from '@/features/moderation/automated'
import { firstPlainIssue, plainFieldErrors } from '@/lib/validation/plain-messages'
import { mobileError, mobileJson, readMobileJsonBody } from './http'
import { notInAppAnswer, type IncludedOnWebsite } from './included-on-website'
import { isAppCourse } from './learn'

/**
 * Mobile app (API v1, batch 8): quizzes and assignments in the courses the app shows (free and recorded, as the rest
 * of Learn in the app). Every rule is the website's own: the learner quiz and assignment repositories decide access
 * (enrolment, release, drip, prerequisites, attempts, time limits, the answer policy), and the website's words are
 * used for every refusal (features/learning/learner-quiz-rules.ts, learner-assignment-rules.ts).
 *
 * GET  /learn/courses/:slug/lessons/:id/quiz                  { quiz: MobileQuiz }
 * GET  /learn/courses/:slug/lessons/:id/assignment            { assignment: MobileAssignment }   the state plus `instructions`
 * POST /learn/courses/:slug/lessons/:id/assignment/uploads    { submissionId, file: { name, mimeType, size } } → { upload }
 * GET  /learn/assignment-attachments/:id                      { url }   a five-minute signed link, as the website's
 * A course the member's organization gave them from its private training plan that is not in the app answers these
 * routes with "Open this course on the website" (included-on-website.ts; owner, 30 Dec 2026).
 *
 * POST /learn/answers   (written answers: one exact path for the edge firewall, every id in the body)
 *   { action: 'quiz_start', slug, lessonId }                                       → { session }
 *   { action: 'quiz_save', slug, lessonId, sessionId, answers }                    → { savedAt } | { timeUp: true, result }
 *   { action: 'quiz_submit', slug, lessonId, answers, submissionKey, sessionId? }  → { result }
 *   { action: 'assignment_submit', slug, lessonId, responseText, submissionId, attachments } → { submission }
 *   { action: 'review', slug, rating, body? }                                      → { review }   (parity F2: rate a course)
 */

export type MobileQuiz = Pick<LearnerQuiz,
  'id' | 'lessonId' | 'passPercentage' | 'instructions' | 'maxAttempts' | 'attemptsUsed' | 'questions' | 'settings'
  | 'usesSessions' | 'questionCount' | 'session' | 'awaitingGrading'
> & { attempts: NonNullable<LearnerQuiz['attemptHistory']> }

/**
 * The assignment as the app shows it: the website's state plus the instructions the course player shows above the
 * submission form (assignment-activity.tsx). Plain text, as on the website: keep its line breaks (the website renders
 * it with white-space: pre-wrap). Null when the lesson has none or is not open to the member.
 */
export type MobileAssignment = LearnerAssignmentState & { instructions: string | null }

export type MobileLearnWorkDependencies = {
  /**
   * Private training (owner, 30 Dec 2026): true when the member's organization gave them this course free from its
   * plan; with siteOrigin, a course that is not in the app then answers "Open this course on the website"
   * (included-on-website.ts). Optional: left out, nothing changes.
   */
  includedOnWebsite?: IncludedOnWebsite
  siteOrigin?: () => string
  getPublishedCourseBySlug: (slug: string) => Promise<MarketplaceCourse | null>
  getQuiz: (learnerId: string, slug: string, lessonId: string) => Promise<LearnerQuiz | null>
  startQuiz: (learnerId: string, slug: string, lessonId: string) => Promise<LearnerQuizSession>
  saveQuizAnswers: (learnerId: string, slug: string, lessonId: string, sessionId: string, answers: LearnerQuizAnswerInput[]) => Promise<
    { saved: true; savedAt: string } | { saved: false; result: LearnerQuizAttemptResult }
  >
  submitQuiz: (learnerId: string, slug: string, lessonId: string, answers: LearnerQuizAnswerInput[], submissionKey: string, sessionId: string | null) => Promise<LearnerQuizAttemptResult>
  getAssignment: (learnerId: string, slug: string, lessonId: string) => Promise<LearnerAssignmentState | null>
  /** The website's learner course (the course player's source): lesson access and the assignment instructions. */
  getLearnerCourse: (learnerId: string, slug: string) => Promise<LearnerCourse | null>
  getSubmissionTarget: (learnerId: string, slug: string, lessonId: string) => Promise<AssignmentSubmissionTarget>
  createUpload: (input: AssignmentSubmissionTarget & { submissionId: string; name: string; mimeType: string; size: number }) => Promise<{ storagePath: string; uploadUrl: string; mimeType: string; name: string }>
  verifyUpload: (input: AssignmentSubmissionTarget & { submissionId: string; storagePath: string; name: string; mimeType: string; size: number }) => Promise<VerifiedAssignmentAttachment>
  submitAssignment: (learnerId: string, slug: string, lessonId: string, submission: { responseText: string | null; submissionId: string | null; attachments: VerifiedAssignmentAttachment[] }) => Promise<{
    attemptId: string; attemptNumber: number; status: 'submitted'; submittedAt: string; completed: false
  }>
  getAttachment: (viewerId: string, attachmentId: string) => Promise<{ storagePath: string; fileName: string; contentType: string } | null>
  attachmentUrl: (attachment: { storagePath: string; fileName: string; contentType: string }) => Promise<string>
  /** Parity F2: the website's rating write (course-rating-repository saveReview: eligibility, screening, moderation). */
  saveReview: (learnerId: string, courseId: string, input: { rating: number; body: string }) => Promise<OwnCourseReview>
}

const slugSchema = z.string().min(1).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const uuid = z.string().uuid()
const NOT_IN_APP = 'This course isn’t available in the app.'
/** An assignment's written response may be 50,000 characters, as on the website. */
export const LEARN_ANSWERS_BODY_MAX_BYTES = 256 * 1024

const where = { slug: slugSchema, lessonId: uuid }
const answersBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('quiz_start'), ...where }).strict(),
  z.object({ action: z.literal('quiz_save'), ...where, sessionId: uuid, answers: quizAnswersSchema }).strict(),
  z.object({ action: z.literal('quiz_submit'), ...where, answers: quizAnswersSchema, submissionKey: uuid, sessionId: uuid.nullable().optional() }).strict(),
  z.object({ action: z.literal('assignment_submit'), ...where, ...assignmentSubmissionSchema.shape }).strict(),
])
const uploadBody = z.object({ submissionId: uuid, file: assignmentFileSchema }).strict()

/**
 * Parity F2: rating a course, with the website's rules and words (course-rating-actions.ts saveCourseReview, a
 * server action the app cannot call). The rating and the optional review are checked exactly as the website checks them.
 */
const reviewBody = z.object({ action: z.literal('review'), slug: slugSchema, rating: z.unknown(), body: z.unknown().optional() }).strict()
const reviewSchema = z.object({
  rating: z.number({ error: 'Choose from 1 to 5 stars.' }).int('Choose from 1 to 5 stars.').min(1, 'Choose from 1 to 5 stars.').max(5, 'Choose from 1 to 5 stars.'),
  body: z.string().max(REVIEW_BODY_MAX_LENGTH, 'Your review can be at most 2,000 characters.').default(''),
})
const REVIEW_LABELS = { rating: 'Rating', body: 'Your review' }
const REVIEW_ERRORS: Record<string, string> = {
  review_not_enrolled: 'Only learners enrolled in this course can rate it.',
  review_course_team: 'People who run this course can’t rate it.',
  review_access_ended: 'Your access to this course has ended, so you can’t rate it now.',
  review_progress_too_low: 'You can rate this course once you’ve completed at least 20% of it.',
}

/** Quiz refusals: the website's words, with a status the app can branch on. */
function quizRefusal(error: unknown, fallback = QUIZ_SUBMIT_FAILED) {
  const code = error instanceof Error ? error.message : ''
  const text = quizErrorMessage(error)
  const message = text === QUIZ_SUBMIT_FAILED ? fallback : text
  if (code === 'quiz_not_accessible') return mobileError(403, 'not_permitted', message)
  if (code === 'quiz_answers_invalid') return mobileError(400, 'invalid_request', message)
  if (code === 'learning_attempt_limit_reached') return mobileError(409, 'limit_reached', message)
  if (['quiz_not_ready', 'quiz_awaiting_grading', 'quiz_session_closed', 'quiz_already_passed', 'quiz_session_stale', 'quiz_time_up', 'quiz_session_not_needed'].includes(code)) {
    return mobileError(409, 'conflict', code === 'quiz_session_not_needed' ? 'This quiz is answered without starting an attempt.' : message)
  }
  return mobileError(500, 'server_error', message)
}

function assignmentRefusal(error: unknown) {
  const code = error instanceof Error ? error.message : ''
  const message = assignmentErrorMessage(error)
  if (code === 'assignment_not_accessible') return mobileError(403, 'not_permitted', message)
  if (code === 'learning_attempt_limit_reached') return mobileError(409, 'limit_reached', message)
  if (code === 'assignment_already_completed' || code === 'assignment_review_pending') return mobileError(409, 'conflict', message)
  if (['assignment_submission_empty', 'assignment_too_many_files', 'assignment_attachment_invalid'].includes(code) || (error instanceof Error && error.name === 'AssignmentAttachmentError')) {
    return mobileError(400, 'invalid_request', message)
  }
  return mobileError(500, 'server_error', message)
}

export function createMobileLearnWork(deps: MobileLearnWorkDependencies) {
  /** The website's learner repositories check enrolment and access; this keeps the app to the courses it shows. */
  function notInApp(user: AwsVerifiedUser, slug: string) {
    return notInAppAnswer({ check: deps.includedOnWebsite, user, slug, origin: deps.siteOrigin, notInAppMessage: NOT_IN_APP })
  }

  async function inAppCourse(slug: string, lessonId: string) {
    if (!slugSchema.safeParse(slug).success || !uuid.safeParse(lessonId).success) return false
    const course = await deps.getPublishedCourseBySlug(slug)
    return Boolean(course && isAppCourse(course))
  }

  async function quizAnswers(user: AwsVerifiedUser, input: z.infer<typeof answersBody>) {
    if (input.action === 'quiz_start') {
      try {
        return mobileJson({ session: await deps.startQuiz(user.id, input.slug, input.lessonId) })
      } catch (error) {
        return quizRefusal(error, 'We could not start this quiz. Please try again.')
      }
    }
    if (input.action === 'quiz_save') {
      try {
        const saved = await deps.saveQuizAnswers(user.id, input.slug, input.lessonId, input.sessionId, input.answers)
        // After the deadline the server submits the attempt with the saved answers instead.
        return saved.saved ? mobileJson({ savedAt: saved.savedAt }) : mobileJson({ timeUp: true, result: saved.result })
      } catch (error) {
        return quizRefusal(error, 'Your answers could not be saved. Check your connection; they are saved again with your next answer.')
      }
    }
    if (input.action === 'quiz_submit') {
      const sessionId = input.sessionId ?? null
      // A plain quiz is submitted with every answer; a started attempt may be submitted with none (time up).
      if (!sessionId && input.answers.length === 0) return mobileError(400, 'invalid_request', 'Invalid quiz submission.')
      try {
        return mobileJson({ result: await deps.submitQuiz(user.id, input.slug, input.lessonId, input.answers, input.submissionKey, sessionId) })
      } catch (error) {
        return quizRefusal(error)
      }
    }
    return null
  }

  async function review(user: AwsVerifiedUser, raw: unknown) {
    const envelope = reviewBody.safeParse(raw)
    if (!envelope.success) return mobileError(400, 'invalid_request', 'Check your rating and try again.')
    const { slug, rating, body } = envelope.data
    const parsed = reviewSchema.safeParse({ rating, body: typeof body === 'string' ? body : '' })
    if (!parsed.success) {
      return mobileJson({
        error: { code: 'invalid_request', message: firstPlainIssue(parsed.error, 'Check your rating and try again.', REVIEW_LABELS), fields: plainFieldErrors(parsed.error, REVIEW_LABELS) },
      }, { status: 400 })
    }
    const course = await deps.getPublishedCourseBySlug(slug)
    if (!course || !isAppCourse(course)) return mobileError(404, 'not_found', NOT_IN_APP)
    try {
      return mobileJson({ review: await deps.saveReview(user.id, course.id, parsed.data) })
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      if (code === 'review_blocked') return mobileError(403, 'content_blocked', moderationBlockMessage())
      if (REVIEW_ERRORS[code]) return mobileError(403, 'not_permitted', REVIEW_ERRORS[code]!)
      console.error('[mobile_course_review_save_failed]', { code: code.slice(0, 80) || 'unknown_error' })
      return mobileError(500, 'server_error', 'We could not save your rating. Please try again.')
    }
  }

  return {
    async quiz(user: AwsVerifiedUser, slug: string, lessonId: string) {
      if (!await inAppCourse(slug, lessonId)) return notInApp(user, slug)
      const quiz = await deps.getQuiz(user.id, slug, lessonId)
      if (!quiz) return mobileError(403, 'not_permitted', 'This quiz is not available in your learning enrollment.')
      const result: MobileQuiz = {
        id: quiz.id,
        lessonId: quiz.lessonId,
        passPercentage: quiz.passPercentage,
        instructions: quiz.instructions,
        maxAttempts: quiz.maxAttempts,
        attemptsUsed: quiz.attemptsUsed,
        questions: quiz.questions,
        settings: quiz.settings,
        usesSessions: quiz.usesSessions,
        questionCount: quiz.questionCount,
        session: quiz.session ?? null,
        awaitingGrading: Boolean(quiz.awaitingGrading),
        attempts: quiz.attemptHistory ?? [],
      }
      return mobileJson({ quiz: result })
    },

    async assignment(user: AwsVerifiedUser, slug: string, lessonId: string) {
      if (!await inAppCourse(slug, lessonId)) return notInApp(user, slug)
      const [state, learner] = await Promise.all([deps.getAssignment(user.id, slug, lessonId), deps.getLearnerCourse(user.id, slug)])
      if (!state) return mobileError(403, 'not_permitted', 'This assignment is not available.')
      const lesson = learner?.sections.flatMap((section) => section.lessons).find((item) => item.id === lessonId)
      const instructions = lesson?.isAvailable && lesson.assignment?.instructions ? lesson.assignment.instructions : null
      const assignment: MobileAssignment = { ...state, instructions }
      return mobileJson({ assignment })
    },

    async upload(user: AwsVerifiedUser, slug: string, lessonId: string, request: Request) {
      if (!await inAppCourse(slug, lessonId)) return notInApp(user, slug)
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = uploadBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'This file is empty or larger than 100 MB.')
      try {
        const target = await deps.getSubmissionTarget(user.id, slug, lessonId)
        const upload = await deps.createUpload({ ...target, submissionId: parsed.data.submissionId, ...parsed.data.file })
        return mobileJson({ upload })
      } catch (error) {
        return assignmentRefusal(error)
      }
    },

    async attachment(user: AwsVerifiedUser, attachmentId: string) {
      // The learner, the course's trainers or a platform administrator (the website's rule); 404 for everyone else.
      const found = uuid.safeParse(attachmentId).success ? await deps.getAttachment(user.id, attachmentId) : null
      if (!found) return mobileError(404, 'not_found', 'This file is not available.')
      return mobileJson({ url: await deps.attachmentUrl(found) })
    },

    async answers(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request, LEARN_ANSWERS_BODY_MAX_BYTES)
      if (!body.ok) return body.response
      // A rating names a course, not a lesson: handled before the quiz and assignment checks, with its own course check.
      if (body.body && typeof body.body === 'object' && (body.body as { action?: unknown }).action === 'review') return review(user, body.body)
      const parsed = answersBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Invalid quiz or assignment submission.')
      const input = parsed.data
      if (!await inAppCourse(input.slug, input.lessonId)) return notInApp(user, input.slug)

      const quiz = await quizAnswers(user, input)
      if (quiz) return quiz
      if (input.action !== 'assignment_submit') return mobileError(400, 'invalid_request', 'Invalid quiz or assignment submission.')

      if (!input.responseText && input.attachments.length === 0) {
        return mobileError(400, 'invalid_request', 'Write a response or attach a file before submitting.')
      }
      if (input.attachments.length > 0 && !input.submissionId) return mobileError(400, 'invalid_request', 'Invalid assignment submission.')
      try {
        const target = await deps.getSubmissionTarget(user.id, input.slug, input.lessonId)
        if (input.attachments.length > target.rules.maxFiles) {
          return mobileError(400, 'invalid_request', `This assignment accepts up to ${target.rules.maxFiles} file${target.rules.maxFiles === 1 ? '' : 's'}. Remove some and submit again.`)
        }
        const verified: VerifiedAssignmentAttachment[] = []
        for (const attachment of input.attachments) {
          verified.push(await deps.verifyUpload({ ...target, submissionId: input.submissionId!, ...attachment }))
        }
        const submission = await deps.submitAssignment(user.id, input.slug, input.lessonId, {
          responseText: input.responseText || null,
          submissionId: input.submissionId,
          attachments: verified,
        })
        return mobileJson({ submission })
      } catch (error) {
        return assignmentRefusal(error)
      }
    },
  }
}

