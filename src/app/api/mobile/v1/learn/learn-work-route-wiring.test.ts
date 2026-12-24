import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  quiz: vi.fn(async () => Response.json({ quiz: null })),
  assignment: vi.fn(async () => Response.json({ assignment: null })),
  upload: vi.fn(async () => Response.json({ upload: null })),
  attachment: vi.fn(async () => Response.json({ url: null })),
  answers: vi.fn(async () => Response.json({ result: null })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-learn-work', () => ({
  mobileLearnWork: { quiz: mocks.quiz, assignment: mocks.assignment, upload: mocks.upload, attachment: mocks.attachment, answers: mocks.answers },
}))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const LESSON = '00000000-0000-4000-8000-0000000000a1'
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>

async function routes() {
  return {
    quiz: await import('./courses/[slug]/lessons/[lessonId]/quiz/route') as unknown as Module,
    assignment: await import('./courses/[slug]/lessons/[lessonId]/assignment/route') as unknown as Module,
    upload: await import('./courses/[slug]/lessons/[lessonId]/assignment/uploads/route') as unknown as Module,
    attachment: await import('./assignment-attachments/[id]/route') as unknown as Module,
    answers: await import('./answers/route') as unknown as Module,
  }
}

const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/learn/${path}`, { method, headers: { authorization: 'Bearer t' } })
const lesson = { params: Promise.resolve({ slug: 'ballast', lessonId: LESSON }) }
const methods = (module: Module) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile quiz and assignment routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const all = await routes()
    expect(methods(all.quiz)).toEqual(['GET'])
    expect(methods(all.assignment)).toEqual(['GET'])
    expect(methods(all.upload)).toEqual(['POST'])
    expect(methods(all.attachment)).toEqual(['GET'])
    expect(methods(all.answers)).toEqual(['POST'])
  })

  it('refuse a request without a signed-in member (401) before reading or writing anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const all = await routes()
    expect((await all.quiz.GET!(request('x'), lesson)).status).toBe(401)
    expect((await all.assignment.GET!(request('x'), lesson)).status).toBe(401)
    expect((await all.upload.POST!(request('x', 'POST'), lesson)).status).toBe(401)
    expect((await all.attachment.GET!(request('x'), { params: Promise.resolve({ id: LESSON }) })).status).toBe(401)
    expect((await all.answers.POST!(request('answers', 'POST'), undefined)).status).toBe(401)
    for (const fn of [mocks.quiz, mocks.assignment, mocks.upload, mocks.attachment, mocks.answers]) expect(fn).not.toHaveBeenCalled()
  })

  it('pass the member, the path ids and the request on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    await all.quiz.GET!(request('x'), lesson)
    expect(mocks.quiz).toHaveBeenCalledWith(USER, 'ballast', LESSON)
    await all.assignment.GET!(request('x'), lesson)
    expect(mocks.assignment).toHaveBeenCalledWith(USER, 'ballast', LESSON)
    const upload = request('x', 'POST')
    await all.upload.POST!(upload, lesson)
    expect(mocks.upload).toHaveBeenCalledWith(USER, 'ballast', LESSON, upload)
    await all.attachment.GET!(request('x'), { params: Promise.resolve({ id: LESSON }) })
    expect(mocks.attachment).toHaveBeenCalledWith(USER, LESSON)
    const answers = request('answers', 'POST')
    await all.answers.POST!(answers, undefined)
    expect(mocks.answers).toHaveBeenCalledWith(USER, answers)
  })
})
