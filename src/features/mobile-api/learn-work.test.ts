import { describe, expect, it, vi } from 'vitest'
import type { LearnerCourse } from '@/features/learning/learner-course-repository'
import type { MarketplaceCourse } from '@/features/learning/marketplace-repository'
import { createMobileLearnWork, type MobileLearnWorkDependencies } from './learn-work'

const viewer = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.com' }
const LESSON = '11111111-1111-4111-8111-111111111111'
const SESSION = '22222222-2222-4222-8222-222222222222'
const KEY = '33333333-3333-4333-8333-333333333333'
const QUESTION = '44444444-4444-4444-8444-444444444444'
const OPTION = '55555555-5555-4555-8555-555555555555'
const SUBMISSION = '66666666-6666-4666-8666-666666666666'
const ATTACHMENT = '77777777-7777-4777-8777-777777777777'

const course = (overrides: Partial<MarketplaceCourse> = {}) => ({
  id: 'course-1', slug: 'ballast', accessType: 'free', priceMinor: 0, courseFormat: 'recorded', ...overrides,
}) as unknown as MarketplaceCourse

const INSTRUCTIONS = 'Write up the ballast exchange log.\n\nAttach the signed sheet.'
/** The website's learner course with one open assignment lesson (the course player's source). */
const learnerCourse = (lesson: Record<string, unknown> = {}) => ({
  sections: [{ id: 's-1', title: 'Ballast', lessons: [{ id: LESSON, isAvailable: true, assignment: { instructions: INSTRUCTIONS, acceptedExtensions: [], maxUploadBytes: 1 }, ...lesson }] }],
}) as unknown as LearnerCourse

const RULES = { acceptedExtensions: [], maxUploadBytes: 100 * 1024 * 1024, maxFiles: 2 }
const TARGET = { enrollmentId: 'enrol-1', lessonId: LESSON, rules: RULES }
const RESULT = { attemptId: 'a-1', attemptNumber: 1, submittedAt: '2026-12-22T08:00:00.000Z', score: 1, totalQuestions: 1, percentage: 100, passPercentage: 70, passed: true, enrollmentCompleted: false, completedLessons: 1, totalLessons: 3, progressPercent: 33, answers: [] }

function setup(overrides: Partial<MobileLearnWorkDependencies> = {}) {
  const deps: MobileLearnWorkDependencies = {
    getPublishedCourseBySlug: vi.fn(async () => course()),
    getQuiz: vi.fn(async () => ({
      id: 'quiz-1', lessonId: LESSON, passPercentage: 70, instructions: null, maxAttempts: 3, attemptsUsed: 1,
      questions: [{ id: QUESTION, prompt: 'Which side is port?', position: 0, options: [{ id: OPTION, label: 'Left', position: 0 }] }],
      attemptHistory: [{ attemptId: 'a-0', attemptNumber: 1, submittedAt: '2026-12-20T08:00:00.000Z', score: 0, totalQuestions: 1, percentage: 0, passPercentage: 70, passed: false }],
    })),
    startQuiz: vi.fn(async () => ({ id: SESSION, startedAt: 'x', deadlineAt: null, serverNow: 'x', questions: [], answers: {} })),
    saveQuizAnswers: vi.fn(async () => ({ saved: true as const, savedAt: '2026-12-22T08:00:00.000Z' })),
    submitQuiz: vi.fn(async () => RESULT),
    getAssignment: vi.fn(async () => ({ completed: false, maxPoints: 10, passingPercentage: 60, maxAttempts: null, attemptsUsed: 0, attemptsRemaining: null, reviewPending: false, latestAttempt: null, attempts: [], attachmentRules: RULES })),
    getLearnerCourse: vi.fn(async () => learnerCourse()),
    getSubmissionTarget: vi.fn(async () => TARGET),
    createUpload: vi.fn(async (input) => ({ storagePath: `learning-submissions/x/${input.name}`, uploadUrl: 'https://upload.example/u', mimeType: input.mimeType, name: input.name })),
    verifyUpload: vi.fn(async (input) => ({ storagePath: input.storagePath, fileName: input.name, contentType: input.mimeType, sizeBytes: input.size })),
    submitAssignment: vi.fn(async () => ({ attemptId: SUBMISSION, attemptNumber: 1, status: 'submitted' as const, submittedAt: '2026-12-22T08:00:00.000Z', completed: false as const })),
    getAttachment: vi.fn(async () => ({ storagePath: 'learning-submissions/x/a.pdf', fileName: 'a.pdf', contentType: 'application/pdf' })),
    attachmentUrl: vi.fn(async () => 'https://media.example/a.pdf?signed'),
    saveReview: vi.fn(async (_learnerId, _courseId, input) => ({ id: 'review-1', rating: input.rating, body: input.body.trim(), status: 'pending' as const, updatedAt: '2026-12-24T08:00:00.000Z' })),
    ...overrides,
  }
  return { work: createMobileLearnWork(deps), deps }
}

const post = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/learn/answers', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const where = { slug: 'ballast', lessonId: LESSON }
const answer = [{ questionId: QUESTION, optionId: OPTION }]

describe('mobile Learn: quizzes', () => {
  it('shows a quiz as the learner sees it on the website, with their attempts', async () => {
    const { work, deps } = setup()
    const response = await work.quiz(viewer, 'ballast', LESSON)
    expect(response.status).toBe(200)
    const { quiz } = await response.json()
    expect(quiz).toMatchObject({ id: 'quiz-1', attemptsUsed: 1, maxAttempts: 3, awaitingGrading: false, session: null })
    expect(quiz.questions[0].options).toEqual([{ id: OPTION, label: 'Left', position: 0 }])
    expect(quiz.attempts).toHaveLength(1)
    expect(deps.getQuiz).toHaveBeenCalledWith(viewer.id, 'ballast', LESSON)
  })

  it('keeps paid and live courses out of the app, and answers a lesson the member cannot open with 403', async () => {
    const paid = setup({ getPublishedCourseBySlug: vi.fn(async () => course({ accessType: 'paid', priceMinor: 50000 } as Partial<MarketplaceCourse>)) })
    expect((await paid.work.quiz(viewer, 'ballast', LESSON)).status).toBe(404)
    expect(paid.deps.getQuiz).not.toHaveBeenCalled()
    const live = setup({ getPublishedCourseBySlug: vi.fn(async () => course({ courseFormat: 'live_cohort' } as Partial<MarketplaceCourse>)) })
    expect((await live.work.quiz(viewer, 'ballast', LESSON)).status).toBe(404)
    const locked = setup({ getQuiz: vi.fn(async () => null) })
    const response = await locked.work.quiz(viewer, 'ballast', LESSON)
    expect(response.status).toBe(403)
    expect((await response.json()).error.message).toBe('This quiz is not available in your learning enrollment.')
    expect((await setup().work.quiz(viewer, 'Not A Slug', LESSON)).status).toBe(404)
  })

  it('starts, saves and submits through the website’s repository with the member’s id', async () => {
    const { work, deps } = setup()
    expect(await (await work.answers(viewer, post({ action: 'quiz_start', ...where }))).json()).toEqual({ session: expect.objectContaining({ id: SESSION }) })
    expect(deps.startQuiz).toHaveBeenCalledWith(viewer.id, 'ballast', LESSON)
    expect(await (await work.answers(viewer, post({ action: 'quiz_save', ...where, sessionId: SESSION, answers: answer }))).json()).toEqual({ savedAt: '2026-12-22T08:00:00.000Z' })
    expect(deps.saveQuizAnswers).toHaveBeenCalledWith(viewer.id, 'ballast', LESSON, SESSION, answer)
    expect(await (await work.answers(viewer, post({ action: 'quiz_submit', ...where, answers: answer, submissionKey: KEY }))).json()).toEqual({ result: RESULT })
    expect(deps.submitQuiz).toHaveBeenCalledWith(viewer.id, 'ballast', LESSON, answer, KEY, null)
    await work.answers(viewer, post({ action: 'quiz_submit', ...where, answers: [], submissionKey: KEY, sessionId: SESSION }))
    expect(deps.submitQuiz).toHaveBeenLastCalledWith(viewer.id, 'ballast', LESSON, [], KEY, SESSION)
  })

  it('submits a timed attempt the server finished when the time ran out', async () => {
    const { work } = setup({ saveQuizAnswers: vi.fn(async () => ({ saved: false as const, result: { ...RESULT, autoSubmitted: true } })) })
    expect(await (await work.answers(viewer, post({ action: 'quiz_save', ...where, sessionId: SESSION, answers: answer }))).json()).toEqual({ timeUp: true, result: { ...RESULT, autoSubmitted: true } })
  })

  it('answers refusals with the website’s words', async () => {
    const refused = (code: string) => setup({ submitQuiz: vi.fn(async () => { throw new Error(code) }) }).work
      .answers(viewer, post({ action: 'quiz_submit', ...where, answers: answer, submissionKey: KEY }))
    const limit = await refused('learning_attempt_limit_reached')
    expect(limit.status).toBe(409)
    expect((await limit.json()).error).toEqual({ code: 'limit_reached', message: 'You have used all your attempts for this quiz, so this answer was not submitted.' })
    const stale = await refused('quiz_session_stale')
    expect(stale.status).toBe(409)
    expect((await stale.json()).error.message).toMatch(/^Your trainer updated this quiz/)
    expect((await refused('quiz_not_accessible')).status).toBe(403)
    expect((await refused('quiz_answers_invalid')).status).toBe(400)
    const broken = await refused('boom')
    expect(broken.status).toBe(500)
    expect((await broken.json()).error.message).toBe('We could not submit this quiz. Please try again.')
    const notStarted = await setup({ startQuiz: vi.fn(async () => { throw new Error('boom') }) }).work.answers(viewer, post({ action: 'quiz_start', ...where }))
    expect((await notStarted.json()).error.message).toBe('We could not start this quiz. Please try again.')
  })

  it('refuses a plain quiz submitted without answers, and bodies that are not a quiz or assignment', async () => {
    const { work, deps } = setup()
    expect((await work.answers(viewer, post({ action: 'quiz_submit', ...where, answers: [], submissionKey: KEY }))).status).toBe(400)
    expect((await work.answers(viewer, post({ action: 'quiz_grade', ...where }))).status).toBe(400)
    expect((await work.answers(viewer, post({ action: 'quiz_start', ...where, extra: 1 }))).status).toBe(400)
    expect(deps.submitQuiz).not.toHaveBeenCalled()
  })
})

describe('mobile Learn: assignments', () => {
  it('shows the assignment state from the website’s repository', async () => {
    const { work, deps } = setup()
    const { assignment } = await (await work.assignment(viewer, 'ballast', LESSON)).json()
    expect(assignment).toMatchObject({ maxPoints: 10, attachmentRules: RULES })
    expect(deps.getAssignment).toHaveBeenCalledWith(viewer.id, 'ballast', LESSON)
    expect((await setup({ getAssignment: vi.fn(async () => null) }).work.assignment(viewer, 'ballast', LESSON)).status).toBe(403)
  })

  it('returns the instructions the website shows above the submission form, line breaks kept', async () => {
    const { work, deps } = setup()
    const { assignment } = await (await work.assignment(viewer, 'ballast', LESSON)).json()
    expect(assignment.instructions).toBe(INSTRUCTIONS)
    expect(deps.getLearnerCourse).toHaveBeenCalledWith(viewer.id, 'ballast')
  })

  it('gives null instructions when the lesson has none, is not open, or is missing from the learner course', async () => {
    for (const getLearnerCourse of [
      vi.fn(async () => learnerCourse({ assignment: null })),
      vi.fn(async () => learnerCourse({ assignment: { instructions: '', acceptedExtensions: [], maxUploadBytes: 1 } })),
      vi.fn(async () => learnerCourse({ isAvailable: false })),
      vi.fn(async () => learnerCourse({ id: '99999999-9999-4999-8999-999999999999' })),
      vi.fn(async () => null),
    ]) {
      const { assignment } = await (await setup({ getLearnerCourse }).work.assignment(viewer, 'ballast', LESSON)).json()
      expect(assignment.instructions).toBeNull()
      expect(assignment.maxPoints).toBe(10)
    }
  })

  it('signs an upload only for a submission the member can make now, under the website’s file rules', async () => {
    const { work, deps } = setup()
    const request = new Request('https://seanshore.example/u', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: SUBMISSION, file: { name: 'report.pdf', mimeType: 'application/pdf', size: 1000 } }) })
    const { upload } = await (await work.upload(viewer, 'ballast', LESSON, request)).json()
    expect(upload).toEqual({ storagePath: 'learning-submissions/x/report.pdf', uploadUrl: 'https://upload.example/u', mimeType: 'application/pdf', name: 'report.pdf' })
    expect(deps.getSubmissionTarget).toHaveBeenCalledWith(viewer.id, 'ballast', LESSON)
    expect(deps.createUpload).toHaveBeenCalledWith({ ...TARGET, submissionId: SUBMISSION, name: 'report.pdf', mimeType: 'application/pdf', size: 1000 })
    const tooBig = new Request('https://seanshore.example/u', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: SUBMISSION, file: { name: 'a.pdf', mimeType: 'application/pdf', size: 200 * 1024 * 1024 } }) })
    expect((await work.upload(viewer, 'ballast', LESSON, tooBig)).status).toBe(400)
    const closed = setup({ getSubmissionTarget: vi.fn(async () => { throw new Error('assignment_review_pending') }) })
    const response = await closed.work.upload(viewer, 'ballast', LESSON, new Request('https://seanshore.example/u', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: SUBMISSION, file: { name: 'a.pdf', mimeType: 'application/pdf', size: 10 } }) }))
    expect(response.status).toBe(409)
    expect((await response.json()).error.message).toBe('Your latest submission is awaiting mentor review.')
  })

  it('submits text and checked files with the website’s rules', async () => {
    const { work, deps } = setup()
    const attachments = [{ name: 'a.pdf', mimeType: 'application/pdf', size: 10, storagePath: 'learning-submissions/x/a.pdf' }]
    const response = await work.answers(viewer, post({ action: 'assignment_submit', ...where, responseText: '  My answer  ', submissionId: SUBMISSION, attachments }))
    expect(response.status).toBe(200)
    expect((await response.json()).submission).toMatchObject({ attemptId: SUBMISSION, status: 'submitted' })
    expect(deps.verifyUpload).toHaveBeenCalledWith({ ...TARGET, submissionId: SUBMISSION, ...attachments[0] })
    expect(deps.submitAssignment).toHaveBeenCalledWith(viewer.id, 'ballast', LESSON, {
      responseText: 'My answer', submissionId: SUBMISSION, attachments: [{ storagePath: 'learning-submissions/x/a.pdf', fileName: 'a.pdf', contentType: 'application/pdf', sizeBytes: 10 }],
    })
  })

  it('refuses an empty submission, too many files and files without a submission id', async () => {
    const { work, deps } = setup()
    const empty = await work.answers(viewer, post({ action: 'assignment_submit', ...where, responseText: '   ', submissionId: null, attachments: [] }))
    expect((await empty.json()).error.message).toBe('Write a response or attach a file before submitting.')
    const file = { name: 'a.pdf', mimeType: 'application/pdf', size: 10, storagePath: 'p' }
    const many = await work.answers(viewer, post({ action: 'assignment_submit', ...where, responseText: '', submissionId: SUBMISSION, attachments: [file, file, file] }))
    expect((await many.json()).error.message).toBe('This assignment accepts up to 2 files. Remove some and submit again.')
    expect((await work.answers(viewer, post({ action: 'assignment_submit', ...where, responseText: '', submissionId: null, attachments: [file] }))).status).toBe(400)
    expect(deps.submitAssignment).not.toHaveBeenCalled()
  })

  it('takes a long written response, as the website does', async () => {
    const { work, deps } = setup()
    const response = await work.answers(viewer, post({ action: 'assignment_submit', ...where, responseText: 'x'.repeat(50000), submissionId: null, attachments: [] }))
    expect(response.status).toBe(200)
    expect(deps.submitAssignment).toHaveBeenCalled()
  })

  it('links a submitted file only for someone the website lets see it', async () => {
    const { work, deps } = setup()
    expect(await (await work.attachment(viewer, ATTACHMENT)).json()).toEqual({ url: 'https://media.example/a.pdf?signed' })
    expect(deps.getAttachment).toHaveBeenCalledWith(viewer.id, ATTACHMENT)
    expect((await setup({ getAttachment: vi.fn(async () => null) }).work.attachment(viewer, ATTACHMENT)).status).toBe(404)
    expect((await work.attachment(viewer, 'nope')).status).toBe(404)
  })
})

describe('mobile Learn: rating a course (parity F2)', () => {
  it('saves the rating for the member behind the token, before any lesson check', async () => {
    const { work, deps } = setup()
    const response = await work.answers(viewer, post({ action: 'review', slug: 'ballast', rating: 4, body: '  Clear and practical.  ' }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ review: { id: 'review-1', rating: 4, body: 'Clear and practical.', status: 'pending', updatedAt: '2026-12-24T08:00:00.000Z' } })
    expect(deps.saveReview).toHaveBeenCalledWith(viewer.id, 'course-1', { rating: 4, body: '  Clear and practical.  ' })
    expect(deps.getQuiz).not.toHaveBeenCalled()
    // Without a review, as the website's form allows.
    await work.answers(viewer, post({ action: 'review', slug: 'ballast', rating: 5 }))
    expect(deps.saveReview).toHaveBeenLastCalledWith(viewer.id, 'course-1', { rating: 5, body: '' })
  })

  it('checks the rating and the review with the website’s words', async () => {
    const { work, deps } = setup()
    for (const rating of [0, 6, 3.5, '4', null]) {
      const response = await work.answers(viewer, post({ action: 'review', slug: 'ballast', rating }))
      expect(response.status).toBe(400)
      expect((await response.json()).error).toMatchObject({ code: 'invalid_request', message: 'Choose from 1 to 5 stars.', fields: { rating: ['Choose from 1 to 5 stars.'] } })
    }
    const long = await work.answers(viewer, post({ action: 'review', slug: 'ballast', rating: 4, body: 'x'.repeat(2001) }))
    expect((await long.json()).error.message).toBe('Your review can be at most 2,000 characters.')
    for (const body of [{ action: 'review', slug: 'Bad Slug', rating: 4 }, { action: 'review', rating: 4 }, { action: 'review', slug: 'ballast', rating: 4, lessonId: LESSON }]) {
      expect((await work.answers(viewer, post(body))).status).toBe(400)
    }
    expect(deps.saveReview).not.toHaveBeenCalled()
  })

  it('keeps paid and live courses out of the app', async () => {
    for (const overrides of [{ accessType: 'paid', priceMinor: 50000 }, { courseFormat: 'live_cohort' }] as Partial<MarketplaceCourse>[]) {
      const { work, deps } = setup({ getPublishedCourseBySlug: vi.fn(async () => course(overrides)) })
      const response = await work.answers(viewer, post({ action: 'review', slug: 'ballast', rating: 4 }))
      expect(response.status).toBe(404)
      expect((await response.json()).error.message).toBe('This course isn’t available in the app.')
      expect(deps.saveReview).not.toHaveBeenCalled()
    }
  })

  it('maps the website’s refusals: not permitted, blocked by screening, anything else', async () => {
    const cases: [string, number, string, string][] = [
      ['review_not_enrolled', 403, 'not_permitted', 'Only learners enrolled in this course can rate it.'],
      ['review_course_team', 403, 'not_permitted', 'People who run this course can’t rate it.'],
      ['review_access_ended', 403, 'not_permitted', 'Your access to this course has ended, so you can’t rate it now.'],
      ['review_progress_too_low', 403, 'not_permitted', 'You can rate this course once you’ve completed at least 20% of it.'],
      ['review_blocked', 403, 'content_blocked', 'This content could not be published because it appears to violate Sea N Shore community safety rules. Please revise it and try again.'],
      ['database_down', 500, 'server_error', 'We could not save your rating. Please try again.'],
    ]
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const [thrown, status, code, message] of cases) {
      const { work } = setup({ saveReview: vi.fn(async () => { throw new Error(thrown) }) })
      const response = await work.answers(viewer, post({ action: 'review', slug: 'ballast', rating: 4, body: 'Fine.' }))
      expect(response.status).toBe(status)
      expect((await response.json()).error).toEqual({ code, message })
    }
    log.mockRestore()
  })
})
