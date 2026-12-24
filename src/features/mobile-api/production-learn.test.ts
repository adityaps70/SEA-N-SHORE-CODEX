import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Parity F1–F3 (Learn): the course list, the course page, reviews, announcements and the course discussion must work
 * for the member behind the bearer token alone. An app request has no website cookie session: here every cookie-bound
 * read throws, as it would in production, and the routes still answer with the bearer member's id.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  const ballast = {
    id: 'course-1', slug: 'ballast', title: 'Ballast', subtitle: null, category: 'Safety', level: 'beginner', language: 'English',
    mentorName: 'Ocean Academy', thumbnailPath: null, trailerPath: 'learning/u/c/trailer/t.mp4', certificateEnabled: true, description: '',
    learningOutcomes: [], requirements: [], targetAudience: [], accessType: 'free', priceMinor: 0, courseFormat: 'recorded',
  }
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    ballast,
    verifyMobileRequest: vi.fn(),
    listPublishedCourses: vi.fn(async () => [ballast]),
    getPublishedCourseBySlug: vi.fn(async () => ballast),
    getPublishedCourseOverview: vi.fn(async () => ({ sections: [], lessonCount: 1, durationSeconds: 60, learnerCount: 3, publisher: { kind: 'person', slug: 'capt-rao' } })),
    listLearnerEnrollments: vi.fn(async () => []),
    getLearnerCourse: vi.fn(async () => ({ enrollmentId: 'e1', enrollmentStatus: 'active', completedLessons: 0, totalLessons: 1, progressPercent: 0, accessExpired: false, sections: [] })),
    courseVideoSource: vi.fn(async () => ({ url: 'https://media.example/t.mp4', expiresAt: '2026-12-24T10:00:00Z' })),
    getRecommendedCourses: vi.fn(async () => [{ course: ballast, score: 3, reason: 'For your department' }]),
    getLearnersAlsoTook: vi.fn(async () => [ballast]),
    getPublicReviews: vi.fn(async () => ({ averageRating: 5, reviewCount: 1, reviews: [] })),
    getEligibility: vi.fn(async () => ({ canReview: true, reason: null, progressPercent: 50, review: null })),
    loadMessageAccess: vi.fn(async () => new Map()),
    getResumeCourse: vi.fn(async () => ({ enrollmentId: 'e1', slug: 'ballast', title: 'Ballast', point: { kind: 'all_done', total: 1 } })),
    listForLearner: vi.fn(async () => []),
    getDiscussion: vi.fn(async () => ({ groupId: 'g1', name: 'Ballast learners', visibility: 'private' })),
    openDiscussion: vi.fn(async () => ({ slug: 'ballast-learners', granted: true })),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('next/headers', () => ({ cookies: mocks.noCookie, headers: mocks.noCookie }))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/access/server', () => ({ userCan: vi.fn(async () => true) }))
vi.mock('@/features/learning/marketplace-repository', () => ({
  marketplaceRepository: { listPublishedCourses: mocks.listPublishedCourses, getPublishedCourseBySlug: mocks.getPublishedCourseBySlug, getPublishedCourseOverview: mocks.getPublishedCourseOverview },
}))
vi.mock('@/features/learning/enrollment-repository', () => ({ enrollmentRepository: { listLearnerEnrollments: mocks.listLearnerEnrollments, enrollFreeCourse: vi.fn() } }))
vi.mock('@/features/learning/learner-course-repository', () => ({ learnerCourseRepository: { getLearnerCourse: mocks.getLearnerCourse } }))
vi.mock('@/features/learning/learner-progress-repository', () => ({ learnerProgressRepository: { completeLesson: vi.fn(), savePlaybackPosition: vi.fn() } }))
vi.mock('@/features/learning/lesson-media-source', () => ({ courseVideoSource: mocks.courseVideoSource }))
vi.mock('@/features/ranking/course-suggestions', () => ({ getRecommendedCourses: mocks.getRecommendedCourses, getLearnersAlsoTook: mocks.getLearnersAlsoTook }))
vi.mock('@/features/learning/course-rating-repository', () => ({ courseRatingRepository: { getPublicReviews: mocks.getPublicReviews, getEligibility: mocks.getEligibility } }))
vi.mock('@/features/network/repository', () => ({ networkRepository: { loadMessageAccess: mocks.loadMessageAccess } }))
vi.mock('@/features/learning/learner-home-repository', () => ({ learnerHomeRepository: { getResumeCourse: mocks.getResumeCourse } }))
vi.mock('@/features/learning/course-announcement-repository', () => ({ courseAnnouncementRepository: { listForLearner: mocks.listForLearner } }))
vi.mock('@/features/learning/course-community-repository', () => ({ courseCommunityRepository: { getDiscussion: mocks.getDiscussion, openDiscussion: mocks.openDiscussion } }))
vi.mock('@/lib/aws/storage', () => ({ createMediaReadUrl: vi.fn(async () => null) }))
vi.mock('@/lib/media-cdn/media-cdn', () => ({ cdnImageSrc: vi.fn(() => null) }))
vi.mock('@/lib/site-url', () => ({ siteOrigin: () => 'https://seanshore.example' }))

const USER = { id: '00000000-0000-4000-8000-0000000000a1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const COURSE_ROUTES = '@/app/api/mobile/v1/learn/courses/[slug]'
const call = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const params = { params: Promise.resolve({ slug: 'ballast' }) }

describe('production Learn parity routes (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('GET /learn/courses reads recommendations and the Continue card for the member behind the token', async () => {
    const route = await import('@/app/api/mobile/v1/learn/courses/route') as unknown as Record<string, Route>
    const response = await route.GET!(call('learn/courses'), undefined)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.recommended).toHaveLength(1)
    expect(body.resume).toMatchObject({ slug: 'ballast', kind: 'all_done' })
    expect(mocks.getRecommendedCourses).toHaveBeenCalledWith(USER.id)
    expect(mocks.getResumeCourse).toHaveBeenCalledWith(USER.id)
    expect(mocks.listLearnerEnrollments).toHaveBeenCalledWith(USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /learn/courses/:slug adds the trailer, “Learners also took” and the discussion for the member behind the token', async () => {
    const route = await import(`${COURSE_ROUTES}/route`) as unknown as Record<string, Route>
    const response = await route.GET!(call('learn/courses/ballast'), params)
    expect(response.status).toBe(200)
    const { course } = await response.json()
    expect(course).toMatchObject({ trailer: { url: 'https://media.example/t.mp4' }, publisher: { kind: 'trainer', label: 'Verified trainer' }, rating: { average: 5, count: 1 }, discussion: { name: 'Ballast learners' } })
    expect(mocks.courseVideoSource).toHaveBeenCalledWith('learning/u/c/trailer/t.mp4', 'trailer')
    expect(mocks.getLearnersAlsoTook).toHaveBeenCalledWith('course-1', USER.id)
    expect(mocks.getLearnerCourse).toHaveBeenCalledWith(USER.id, 'ballast')
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET …/reviews reads the member’s own rating state', async () => {
    const route = await import(`${COURSE_ROUTES}/reviews/route`) as unknown as Record<string, Route>
    const response = await route.GET!(call('learn/courses/ballast/reviews'), params)
    expect(response.status).toBe(200)
    expect(mocks.getEligibility).toHaveBeenCalledWith(USER.id, 'course-1')
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET …/reviews hides reviewers a block stands between with the member behind the token, and those it cannot check', async () => {
    const review = (id: string, reviewerId: string) => ({ id, rating: 5, body: 'Good.', reviewedAt: '2026-12-20T00:00:00.000Z', reviewer: { id: reviewerId, name: `Name ${id}`, slug: null }, reply: null })
    mocks.getPublicReviews.mockResolvedValueOnce({ averageRating: 4, reviewCount: 3, reviews: [review('r1', 'p1'), review('r2', 'p2'), review('r3', 'p3')] } as never)
    mocks.loadMessageAccess.mockResolvedValueOnce(new Map([
      ['p1', { permission: 'everyone', blocked: true }],
      ['p2', { permission: 'everyone', blocked: false }],
    ]) as never)
    const route = await import(`${COURSE_ROUTES}/reviews/route`) as unknown as Record<string, Route>
    const body = await (await route.GET!(call('learn/courses/ballast/reviews'), params)).json()
    expect(mocks.loadMessageAccess).toHaveBeenCalledWith(USER.id, ['p1', 'p2', 'p3'])
    expect(body.averageRating).toBe(4)
    expect(body.reviewCount).toBe(3)
    expect(body.reviews.map((item: { id: string }) => item.id)).toEqual(['r2'])
    expect(JSON.stringify(body)).not.toMatch(/"p[123]"/)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET …/announcements checks the enrolment of the member behind the token', async () => {
    const route = await import(`${COURSE_ROUTES}/announcements/route`) as unknown as Record<string, Route>
    const response = await route.GET!(call('learn/courses/ballast/announcements'), params)
    expect(await response.json()).toEqual({ announcements: [] })
    expect(mocks.listForLearner).toHaveBeenCalledWith(USER.id, 'course-1')
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST …/discussion opens the community for the member behind the token', async () => {
    const route = await import(`${COURSE_ROUTES}/discussion/route`) as unknown as Record<string, Route>
    const response = await route.POST!(call('learn/courses/ballast/discussion', 'POST'), params)
    expect(await response.json()).toEqual({ community: { slug: 'ballast-learners' } })
    expect(mocks.openDiscussion).toHaveBeenCalledWith(USER.id, 'course-1')
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
