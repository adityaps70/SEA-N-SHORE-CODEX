import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Batch 8: live sessions work for the member behind the bearer token alone (every cookie-bound read throws here). */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    verifyMobileRequest: vi.fn(),
    upcomingForLearner: vi.fn(async () => []),
    listForLearner: vi.fn(async () => null),
    getForViewer: vi.fn(async () => ({
      session: { id: 'x', startsAt: new Date(Date.now() + 60_000).toISOString(), durationMinutes: 60, meetingUrl: 'https://meet.example/a', status: 'scheduled', recording: null },
      recordingPath: null,
      enrollmentId: 'enrol-1',
    })),
    recordJoin: vi.fn(async () => {}),
    getLearnerCourse: vi.fn(async () => ({ courseId: 'course-1' })),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
// The website's session viewer reads the cookie session; the app never uses it.
vi.mock('@/features/auth/queries', () => ({ getVerifiedUser: mocks.noCookie, requireUser: mocks.noCookie }))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/learning/sessions/session-repository', () => ({
  sessionRepository: { upcomingForLearner: mocks.upcomingForLearner, listForLearner: mocks.listForLearner, getForViewer: mocks.getForViewer, recordJoin: mocks.recordJoin },
}))
vi.mock('@/features/learning/learner-course-repository', () => ({ learnerCourseRepository: { getLearnerCourse: mocks.getLearnerCourse } }))
vi.mock('@/lib/aws/storage', () => ({ createMediaReadUrl: vi.fn(async () => 'https://media.example/x') }))

const USER = { id: '00000000-0000-4000-8000-0000000000a1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ID = '22222222-2222-4222-8222-222222222222'
type Module = Record<string, (request: Request, params: unknown) => Promise<Response>>
const BASE = '@/app/api/mobile/v1/learn'
const request = (method = 'GET') => new Request('https://seanshore.example/api/mobile/v1/learn/sessions', { method, headers: { authorization: 'Bearer t' } })

describe('production live sessions (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('lists, reads a course and joins for the member behind the bearer token', async () => {
    const upcoming = await import(`${BASE}/sessions/route`) as Module
    expect((await upcoming.GET!(request(), undefined)).status).toBe(200)
    expect(mocks.upcomingForLearner).toHaveBeenCalledWith(USER.id, 20)
    const course = await import(`${BASE}/courses/[slug]/sessions/route`) as Module
    expect((await course.GET!(request(), { params: Promise.resolve({ slug: 'ballast' }) })).status).toBe(404)
    expect(mocks.getLearnerCourse).toHaveBeenCalledWith(USER.id, 'ballast')
    expect(mocks.listForLearner).toHaveBeenCalledWith(USER.id, 'course-1')
    const join = await import(`${BASE}/sessions/[id]/join/route`) as Module
    expect(await (await join.POST!(request('POST'), { params: Promise.resolve({ id: ID }) })).json()).toEqual({ meetingUrl: 'https://meet.example/a' })
    expect(mocks.getForViewer).toHaveBeenCalledWith({ actorId: USER.id, allCourses: false }, ID)
    expect(mocks.recordJoin).toHaveBeenCalledWith(USER.id, 'enrol-1', ID)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
