import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  list: vi.fn(async () => Response.json({ courses: [] })),
  course: vi.fn(async () => Response.json({ course: {} })),
  enroll: vi.fn(async () => Response.json({ enrolled: true })),
  lesson: vi.fn(async () => Response.json({ lesson: {} })),
  progress: vi.fn(async () => Response.json({ saved: true })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-learn', () => ({
  mobileLearn: { list: mocks.list, course: mocks.course, enroll: mocks.enroll, lesson: mocks.lesson, progress: mocks.progress },
}))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const LESSON = '00000000-0000-4000-8000-000000000001'
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/learn/${path}`, { method, headers: { authorization: 'Bearer t' } })
const methods = (route: Record<string, unknown>) => Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile learn routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods, only to a signed-in member, with the ids from the path', async () => {
    const paths = ['./courses/route', './courses/[slug]/route', './courses/[slug]/enroll/route', './courses/[slug]/lessons/[lessonId]/route', './progress/route']
    const [list, course, enroll, lesson, progress] = await Promise.all(paths.map(async (path) => await import(path) as unknown as Record<string, Route | undefined>))
    expect([list, course, enroll, lesson, progress].map((route) => methods(route!))).toEqual([['GET'], ['GET'], ['POST'], ['GET'], ['POST']])

    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await list!.GET!(request('courses'), undefined)).status).toBe(401)
    expect((await enroll!.POST!(request('courses/ballast/enroll', 'POST'), { params: Promise.resolve({ slug: 'ballast' }) })).status).toBe(401)
    expect(mocks.enroll).not.toHaveBeenCalled()

    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    await list!.GET!(request('courses'), undefined)
    expect(mocks.list).toHaveBeenCalledWith(USER, expect.any(Request))
    await course!.GET!(request('courses/ballast'), { params: Promise.resolve({ slug: 'ballast' }) })
    expect(mocks.course).toHaveBeenCalledWith(USER, 'ballast')
    await enroll!.POST!(request('courses/ballast/enroll', 'POST'), { params: Promise.resolve({ slug: 'ballast' }) })
    expect(mocks.enroll).toHaveBeenCalledWith(USER, 'ballast')
    await lesson!.GET!(request(`courses/ballast/lessons/${LESSON}`), { params: Promise.resolve({ slug: 'ballast', lessonId: LESSON }) })
    expect(mocks.lesson).toHaveBeenCalledWith(USER, 'ballast', LESSON)
    await progress!.POST!(request('progress', 'POST'), undefined)
    expect(mocks.progress).toHaveBeenCalledWith(USER, expect.any(Request))
  })
})
