import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  upcoming: vi.fn(async () => Response.json({ sessions: [] })),
  course: vi.fn(async () => Response.json({ sessions: [] })),
  join: vi.fn(async () => Response.json({ meetingUrl: null })),
  recording: vi.fn(async () => Response.json({ url: null })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-live-sessions', () => ({
  mobileLiveSessions: { upcoming: mocks.upcoming, course: mocks.course, join: mocks.join, recording: mocks.recording },
}))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ID = '00000000-0000-4000-8000-0000000000a1'
type Module = Record<string, ((request: Request, params: unknown) => Promise<Response>) | undefined>

async function routes() {
  const paths = { upcoming: './route', course: '../courses/[slug]/sessions/route', join: './[id]/join/route', recording: './[id]/recording/route' }
  return {
    upcoming: await import(paths.upcoming) as Module,
    course: await import(paths.course) as Module,
    join: await import(paths.join) as Module,
    recording: await import(paths.recording) as Module,
  }
}
const request = (method = 'GET') => new Request('https://seanshore.example/api/mobile/v1/learn/sessions', { method, headers: { authorization: 'Bearer t' } })
const byId = { params: Promise.resolve({ id: ID }) }
const bySlug = { params: Promise.resolve({ slug: 'ballast' }) }
const methods = (module: Module) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile live session routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const all = await routes()
    expect([methods(all.upcoming), methods(all.course), methods(all.join), methods(all.recording)]).toEqual([['GET'], ['GET'], ['POST'], ['GET']])
  })

  it('refuse a request without a signed-in member (401) before anything runs', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const all = await routes()
    expect((await all.upcoming.GET!(request(), undefined)).status).toBe(401)
    expect((await all.course.GET!(request(), bySlug)).status).toBe(401)
    expect((await all.join.POST!(request('POST'), byId)).status).toBe(401)
    expect((await all.recording.GET!(request(), byId)).status).toBe(401)
    for (const fn of [mocks.upcoming, mocks.course, mocks.join, mocks.recording]) expect(fn).not.toHaveBeenCalled()
  })

  it('pass the member and the path ids on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    await all.upcoming.GET!(request(), undefined)
    expect(mocks.upcoming).toHaveBeenCalledWith(USER)
    await all.course.GET!(request(), bySlug)
    expect(mocks.course).toHaveBeenCalledWith(USER, 'ballast')
    await all.join.POST!(request('POST'), byId)
    expect(mocks.join).toHaveBeenCalledWith(USER, ID)
    await all.recording.GET!(request(), byId)
    expect(mocks.recording).toHaveBeenCalledWith(USER, ID)
  })
})
