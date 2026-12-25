import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 8: quizzes and assignments must work for the member behind the bearer token alone. An app request has no
 * website cookie session: here every cookie-bound read throws, as it would in production, and the routes still answer.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    verifyMobileRequest: vi.fn(),
    getPublishedCourseBySlug: vi.fn(async () => ({ id: 'course-1', slug: 'ballast', accessType: 'free', priceMinor: 0, courseFormat: 'recorded' })),
    getQuizForLearner: vi.fn(async () => ({ id: 'quiz-1', lessonId: LESSON, passPercentage: 70, instructions: null, maxAttempts: null, attemptsUsed: 0, questions: [] })),
    submitQuizAttempt: vi.fn(async () => ({ attemptId: 'a-1', passed: true })),
    getState: vi.fn(async () => ({ completed: false, attempts: [] })),
    getLearnerCourse: vi.fn(async () => ({ sections: [{ lessons: [{ id: LESSON, isAvailable: true, assignment: { instructions: 'Log the exchange.', acceptedExtensions: [], maxUploadBytes: 1 } }] }] })),
    getAttachmentForViewer: vi.fn(async () => ({ storagePath: 'learning-submissions/x/a.pdf', fileName: 'a.pdf', contentType: 'application/pdf' })),
    createAssignmentAttachmentDownloadUrl: vi.fn(async () => 'https://media.example/a.pdf?signed'),
    saveReview: vi.fn(async () => ({ id: 'review-1', rating: 4, body: 'Clear.', status: 'pending', updatedAt: '2026-12-24T08:00:00.000Z' })),
  }
})
const LESSON = '11111111-1111-4111-8111-111111111111'

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/learning/marketplace-repository', () => ({ marketplaceRepository: { getPublishedCourseBySlug: mocks.getPublishedCourseBySlug } }))
vi.mock('@/features/learning/learner-quiz-repository', () => ({
  learnerQuizRepository: { getQuizForLearner: mocks.getQuizForLearner, submitQuizAttempt: mocks.submitQuizAttempt, startQuizAttempt: vi.fn(), saveQuizAnswers: vi.fn() },
}))
vi.mock('@/features/learning/learner-assignment-repository', () => ({
  learnerAssignmentRepository: { getState: mocks.getState, getAttachmentForViewer: mocks.getAttachmentForViewer, getSubmissionTarget: vi.fn(), submit: vi.fn() },
}))
vi.mock('@/features/learning/course-rating-repository', () => ({ REVIEW_BODY_MAX_LENGTH: 2000, courseRatingRepository: { saveReview: mocks.saveReview } }))
vi.mock('@/features/learning/learner-course-repository', () => ({ learnerCourseRepository: { getLearnerCourse: mocks.getLearnerCourse } }))
vi.mock('@/features/learning/assignment-attachments', () => ({
  AssignmentAttachmentError: class extends Error {},
  createAssignmentAttachmentDownloadUrl: mocks.createAssignmentAttachmentDownloadUrl,
  createPendingAssignmentUpload: vi.fn(),
  verifyAssignmentUpload: vi.fn(),
}))

const USER = { id: '00000000-0000-4000-8000-0000000000a1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ATTACHMENT = '22222222-2222-4222-8222-222222222222'
const QUESTION = '33333333-3333-4333-8333-333333333333'
const OPTION = '44444444-4444-4444-8444-444444444444'
const KEY = '55555555-5555-4555-8555-555555555555'
type Route = (request: Request, params: unknown) => Promise<Response>
const LESSON_ROUTES = '@/app/api/mobile/v1/learn/courses/[slug]/lessons/[lessonId]'
const get = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })
const lessonParams = { params: Promise.resolve({ slug: 'ballast', lessonId: LESSON }) }

describe('production quizzes and assignments (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('GET …/quiz reads the quiz for the member behind the bearer token', async () => {
    const route = await import(`${LESSON_ROUTES}/quiz/route`) as Record<string, Route>
    const response = await route.GET!(get(`learn/courses/ballast/lessons/${LESSON}/quiz`), lessonParams)
    expect(response.status).toBe(200)
    expect(mocks.getQuizForLearner).toHaveBeenCalledWith(USER.id, 'ballast', LESSON)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET …/assignment reads the assignment for the member behind the bearer token', async () => {
    const route = await import(`${LESSON_ROUTES}/assignment/route`) as Record<string, Route>
    const response = await route.GET!(get(`learn/courses/ballast/lessons/${LESSON}/assignment`), lessonParams)
    expect(response.status).toBe(200)
    expect((await response.json()).assignment.instructions).toBe('Log the exchange.')
    expect(mocks.getState).toHaveBeenCalledWith(USER.id, 'ballast', LESSON)
    expect(mocks.getLearnerCourse).toHaveBeenCalledWith(USER.id, 'ballast')
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST /learn/answers submits the quiz for the member behind the bearer token', async () => {
    const route = await import('@/app/api/mobile/v1/learn/answers/route') as unknown as Record<string, Route>
    const answers = [{ questionId: QUESTION, optionId: OPTION }]
    const response = await route.POST!(new Request('https://seanshore.example/api/mobile/v1/learn/answers', {
      method: 'POST',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'quiz_submit', slug: 'ballast', lessonId: LESSON, answers, submissionKey: KEY }),
    }), undefined)
    expect(response.status).toBe(200)
    expect(mocks.submitQuizAttempt).toHaveBeenCalledWith(USER.id, 'ballast', LESSON, answers, KEY)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST /learn/answers { action: review } saves the rating for the member behind the bearer token (parity F2)', async () => {
    const route = await import('@/app/api/mobile/v1/learn/answers/route') as unknown as Record<string, Route>
    const response = await route.POST!(new Request('https://seanshore.example/api/mobile/v1/learn/answers', {
      method: 'POST',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'review', slug: 'ballast', rating: 4, body: 'Clear.' }),
    }), undefined)
    expect(response.status).toBe(200)
    expect((await response.json()).review.status).toBe('pending')
    expect(mocks.saveReview).toHaveBeenCalledWith(USER.id, 'course-1', { rating: 4, body: 'Clear.' })
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /learn/assignment-attachments/:id checks the file against the member behind the bearer token', async () => {
    const route = await import('@/app/api/mobile/v1/learn/assignment-attachments/[id]/route') as unknown as Record<string, Route>
    const response = await route.GET!(get(`learn/assignment-attachments/${ATTACHMENT}`), { params: Promise.resolve({ id: ATTACHMENT }) })
    expect(await response.json()).toEqual({ url: 'https://media.example/a.pdf?signed' })
    expect(mocks.getAttachmentForViewer).toHaveBeenCalledWith(USER.id, ATTACHMENT)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
